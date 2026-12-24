//! Raon-1 (`raon1`) artifact recognition and numerical interpretation, from
//! KRAFTON's GGUF (`krafton-ai/llama.cpp`, branch `raon-1-mini`:
//! `src/models/raon1.cpp`, the reference this interpretation follows).
//!
//! Every layer is a mixer and a feed-forward, each between a hyper-connection
//! site (`hc_*_fn`, `_base`, `_scale`) of the Helmert-chart form
//! ([`SinkhornForm::HelmertChart`]) and a scatter over the streams; a
//! sublayer mixes the streams by its own site's `pre`, then its norm, and the
//! exit is the streams' mean under `output_norm`.
//!
//! - The mixer of a layer with `attention.head_count_kv` 0 is Raon delta
//!   attention: Kimi Delta Attention (q, k and v stored apart, each convolved
//!   by its own plane; the per-channel decay
//!   `lower·sigmoid(exp(A_log)·(f_b·f_a·x + dt_bias))`, `ssm_a` holding
//!   `−exp(A_log)`) whose write gate `sigmoid(beta·x + rda·x)` differs from
//!   its erase gate `sigmoid(beta·x)` (`GatedDelta::write_gate`), and a
//!   full-rank sigmoid output gate `ssm_g`.
//! - With `head_count_kv` 1 it is multi-head latent attention without
//!   positions: a low-rank query whose heads are `key_length_mla` wide, of
//!   which the leading `key_length_mla − rope.dimension_count` are absorbed
//!   into the 512-wide latent by `attn_k_b` and the trailing
//!   `rope.dimension_count` pass through unrotated; one key row per token, the
//!   RMS-normed latent then the projection's unnormalized, unrotated tail
//!   (`QueryKeys::Absorbed::tail`); each head's latent output through
//!   `attn_v_b`, gated by `sigmoid(attn_gate·x)` before `attn_output`. The
//!   576-wide rows are read padded with zero columns to 768, a head width
//!   every attention entry takes: `attn_kv_a_mqa` gains zero rows, each
//!   head's block of `attn_k_b` an identity passing its query tail through,
//!   and `attn_v_b` zero columns over the tail and padding. The one latent
//!   is replicated over key heads (`attn_kv_a_mqa` repeated), so each
//!   attends a group of at most [`LATENT_GROUP`] query heads: 768-wide rows over all 40 at once exceed the CUDA prefill
//!   entry's shared memory, and the Vulkan entries take an absorbed group
//!   only of a size dividing 64.
//! - The first `leading_dense_block_count` feed-forwards are dense, the rest
//!   route by sigmoid scores ranked on a selection bias, weights over their
//!   sum scaled by `expert_weights_scale`, with one shared expert; every
//!   expansion is SiTU (`GluLimit::Softcap`).
//! - Reasoning effort steering adds `alpha·ffn_effort_steer` to the
//!   feed-forward output of the steered layers, `alpha` the request's
//!   effort's. Effort `max` (`alpha` 0) steers nothing: the definition is the
//!   model at that effort, the only one a definition without per-request
//!   steering states exactly, and the steering vectors are left unread.

mod family;

pub use family::Raon1Family;

use magnitude_artifacts::{
    gguf::{Directory, Value},
    PackageIdentity,
};
use magnitude_family_common::{binders, Metadata, Tensors};
use magnitude_family_contracts::{
    checked_product, ActivationDType, ActivationFunction, Attention, AttentionGate, AttentionSinks,
    BetaForm, Block, DecayGate, Decoder, DenseFfn, EmbeddingScale, EntryForm, ExitForm, ExitNorm, ExitSite,
    FamilyError, FamilyId, FeedForwardUp, GateFunction, GateProjection, GatedDelta, GluLimit,
    GroupedOutputGate, HeadNorm, HistoryReads, HistoryRows, HistorySource, HyperConnectionExit,
    HyperConnectionMixing, HyperConnections, ImportTransform, InputSemantics, LowRank,
    MediaRowAttention, ModelDefinition, Operator, OutputProjection, ProjectedRows, QueryKeys,
    QueryProjection, RecurrentDecay, RecurrentGate, RecurrentHeadMapping, ResidualForm, RmsNorm,
    Rotary, RouteNormalization, RoutedFfn, RowProducer, RowRounding, ScoreFunction, SinkhornForm,
    SinkhornInput, Sublayer, TokenDomain, ValueNorm, ValueSource, WeightDescriptor,
};

pub const FAMILY_ID: &str = "raon1";

/// llama.cpp's `expert_gating_func` for sigmoid scores.
const SIGMOID: u64 = 2;

/// The epsilon of KDA's q and k L2 norms: transformers' `F.normalize(eps =
/// 1e-6)`, which the header does not state.
const KDA_KEY_NORM_EPSILON: f64 = 1e-6;

/// The effort whose steering is none (`reasoning_effort.alpha` 0).
const UNSTEERED_EFFORT: &str = "max";

/// The latent attention's key row (latent then tail) is read padded to a
/// multiple of this: the widest head the attention entries take whole.
const LATENT_ROW_ALIGN: u64 = 256;

/// The most query heads one replica of the latent serves: the attention
/// entries take a 768-wide absorbed group of at most this many (the CUDA
/// prefill entry's query tile within its shared memory, and a group size
/// dividing 64 on Vulkan).
const LATENT_GROUP: u64 = 8;

/// The key heads the latent is replicated over for `heads` query heads:
/// groups of the largest power of two dividing `heads`, at most
/// [`LATENT_GROUP`].
fn latent_key_heads(heads: u64) -> u64 {
    heads / LATENT_GROUP.min(1u64.checked_shl(heads.trailing_zeros()).unwrap_or(LATENT_GROUP))
}

pub fn recognize(directory: &Directory) -> Result<(), FamilyError> {
    match directory.value("general.architecture").and_then(Value::string) {
        Some(FAMILY_ID) => Ok(()),
        architecture => Err(FamilyError::invalid(format!(
            "GGUF architecture {architecture:?} is not {FAMILY_ID:?}"
        ))),
    }
}

/// A block's mixer (`attention.head_count_kv`: 0 RDA, 1 latent attention).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mixer {
    Rda,
    Latent,
}

/// The header's geometry every layer reads.
struct Geometry {
    hidden: u64,
    heads: u64,
    epsilon: f64,
    streams: u64,
    /// RDA: head width, convolution taps, the decay's lower bound.
    kda_width: u64,
    taps: u64,
    lower: f64,
    /// The rank of the decay's low-rank projection.
    decay_rank: u64,
    /// Latent attention: query rank, latent width and its norms' epsilon,
    /// each query head's width, its unabsorbed tail and each head's value
    /// width.
    query_rank: u64,
    latent: u64,
    latent_epsilon: f64,
    query_width: u64,
    tail: u64,
    value_width: u64,
    /// Feed-forwards: the dense ones, their width, then the routed experts.
    dense: u64,
    dense_width: u64,
    experts: u64,
    selected: u64,
    expert_width: u64,
    shared_width: u64,
    route_scale: f64,
    situ: GluLimit,
}

impl Geometry {
    fn read(m: &Metadata) -> Result<Self, FamilyError> {
        m.invariant_count("expert_gating_func", SIGMOID, "2 (sigmoid)")?;
        m.invariant_count("ssm.conv_kernel", 4, "4")?;
        let latent = m.integer("attention.kv_lora_rank")?;
        let tail = m.integer("rope.dimension_count")?;
        let query_width = m.integer("attention.key_length_mla")?;
        let key_row = product(&[1, latent])?
            .checked_add(tail)
            .ok_or_else(|| FamilyError::invalid("latent key row overflows"))?;
        // Each history row is the latent and the tail, read as key; the
        // latent alone is the value.
        m.invariant_count("attention.key_length", key_row, "kv_lora_rank + rope.dimension_count")?;
        m.invariant_count("attention.value_length", latent, "equal to attention.kv_lora_rank")?;
        if query_width <= tail {
            let key = m.key("attention.key_length_mla");
            return Err(FamilyError::metadata(
                &key,
                format!("{key} {query_width} leaves no absorbed columns beside the {tail}-wide tail"),
            ));
        }
        // The chart's post is `magnitude·sigmoid`, which the site forms at 2.
        let magnitude = m.positive_number("hyper_connection.magnitude")?;
        if magnitude != 2.0 {
            let key = m.key("hyper_connection.magnitude");
            return Err(FamilyError::metadata(&key, format!("{key} {magnitude} is not 2")));
        }
        m.invariant_flag("expert_weights_norm", true, "true (weights over their sum)")?;
        let expert_width = m.integer("expert_feed_forward_length")?;
        let shared = m.integer("expert_shared_count")?;
        if shared != 1 {
            let key = m.key("expert_shared_count");
            return Err(FamilyError::metadata(&key, format!("{key} {shared} is not 1")));
        }
        let situ = GluLimit::softcap(
            m.positive_number("activation.situ_beta")?,
            m.positive_number("activation.situ_linear_beta")?,
        )
        .map_err(|error| FamilyError::invalid(error.to_string()))?;
        Ok(Self {
            hidden: m.integer("embedding_length")?,
            heads: m.integer("attention.head_count")?,
            epsilon: m.positive_number("attention.layer_norm_rms_epsilon")?,
            streams: m.integer("hyper_connection.count")?,
            kda_width: m.integer("kda.head_dim")?,
            taps: 4,
            lower: m.number("kda.gate_lower_bound")?,
            decay_rank: m.integer("ssm.time_step_rank")?,
            query_rank: m.integer("attention.q_lora_rank")?,
            latent,
            latent_epsilon: m.positive_number("attention.latent_norm_rms_epsilon")?,
            query_width,
            tail,
            value_width: m.integer("attention.value_length_mla")?,
            dense: m.integer("leading_dense_block_count")?,
            dense_width: m.integer("feed_forward_length")?,
            experts: m.integer("expert_count")?,
            selected: m.integer("expert_used_count")?,
            expert_width,
            shared_width: expert_width,
            route_scale: m.positive_number("expert_weights_scale")?,
            situ,
        })
    }

    fn rms(&self, weight: WeightDescriptor) -> RmsNorm {
        RmsNorm {
            weight,
            epsilon: self.epsilon,
        }
    }

    fn latent_rms(&self, weight: WeightDescriptor) -> RmsNorm {
        RmsNorm {
            weight,
            epsilon: self.latent_epsilon,
        }
    }

    /// One sublayer between its chart site `hc_{site}_*` and the streams, its
    /// mixed input normalized by `{norm}.weight`.
    fn sited(&self, layer: &mut Layer, site: &str, norm: &str, op: Operator) -> Result<Sublayer, FamilyError> {
        let mut weight = |name: &str, shape: &[u64]| layer.weight(name, shape);
        binders::sinkhorn_sited(
            &mut weight,
            self.streams,
            self.hidden,
            self.epsilon,
            SinkhornForm::HelmertChart,
            site,
            norm,
            op,
        )
    }

    /// Raon delta attention: q, k, v and their convolution planes stored
    /// apart, the write gate's own projection, a full-rank output gate.
    fn rda(&self, layer: &mut Layer) -> Result<GatedDelta, FamilyError> {
        let (heads, width, hidden) = (self.heads, self.kda_width, self.hidden);
        let inner = product(&[heads, width])?;
        let projection = [inner, hidden];
        // Raon writes each plane [inner, 1, taps] (llama.cpp's
        // {taps, 1, inner}).
        let plane: &[u64] = &[inner, 1, self.taps];
        let rank = self.decay_rank;
        Ok(GatedDelta {
            convolution_width: self.taps,
            key_heads: heads,
            value_heads: heads,
            width,
            value_width: None,
            householder_steps: 1,
            head_mapping: RecurrentHeadMapping::Grouped,
            query_key_value: layer.parts(
                ("attn_q.weight", &projection),
                &[("attn_k.weight", &projection), ("attn_v.weight", &projection)],
                false,
            )?,
            convolution: layer.parts(
                ("ssm_conv1d_q.weight", plane),
                &[("ssm_conv1d_k.weight", plane), ("ssm_conv1d_v.weight", plane)],
                true,
            )?,
            // The erase rows, then the write's shift rows.
            beta: layer.parts(
                ("ssm_beta.weight", &[heads, hidden]),
                &[("ssm_rda.weight", &[heads, hidden])],
                false,
            )?,
            beta_form: BetaForm::WriteGate,
            decay: RecurrentDecay::PerChannel {
                projection: LowRank {
                    down: layer.weight("ssm_f_a.weight", &[rank, hidden])?,
                    up: layer.weight("ssm_f_b.weight", &[inner, rank])?,
                },
                bias: layer.weight("ssm_dt.bias", &[inner])?,
                decay: layer.weight("ssm_a", &[heads])?,
                gate: DecayGate::BoundedSigmoid { lower: self.lower },
            },
            key_norm_epsilon: KDA_KEY_NORM_EPSILON,
            norm: self.rms(layer.weight("ssm_norm.weight", &[width])?),
            gate_norm_order: magnitude_family_contracts::GateNormOrder::NormBeforeGate,
            output_gate: RecurrentGate {
                projection: GateProjection::Full(layer.weight("ssm_g.weight", &[inner, hidden])?),
                function: GateFunction::Sigmoid,
            },
            output: layer.weight("attn_output.weight", &[hidden, inner])?,
        })
    }

    /// Latent attention without positions: absorbed heads with an unrotated
    /// tail, gated after each head's value projection.
    fn latent(&self, layer: &mut Layer) -> Result<Attention, FamilyError> {
        let (heads, hidden, latent, tail) = (self.heads, self.hidden, self.latent, self.tail);
        let absorbed = self.query_width - tail;
        let row = latent + tail;
        // The attention entries take a head width up to 256 or a multiple
        // of it; the padding is zero in every key, query and value.
        let padded = row.next_multiple_of(LATENT_ROW_ALIGN);
        let key_heads = latent_key_heads(heads);
        let query = QueryProjection::LowRank {
            down: layer.weight("attn_q_a.weight", &[self.query_rank, hidden])?,
            norm: self.latent_rms(layer.weight("attn_q_a_norm.weight", &[self.query_rank])?),
            up: layer.weight("attn_q_b.weight", &[product(&[heads, self.query_width])?, self.query_rank])?,
        };
        // Head h's block of `attn_k_b` [heads, latent, absorbed] is W_UK_hᵀ;
        // read as [padded, query_width], it also passes the head's trailing
        // `tail` query columns through to the key row's tail.
        let query_keys = QueryKeys::Absorbed {
            weight: layer.transformed(
                "attn_k_b.weight",
                &[heads, latent, absorbed],
                vec![
                    ImportTransform::MergeLeadingAxes,
                    ImportTransform::AbsorbedTail { latent, tail, keys: padded },
                ],
            )?,
            width: self.query_width,
            tail: padded - latent,
        };
        let rows = ProjectedRows {
            key: layer.transformed(
                "attn_kv_a_mqa.weight",
                &[row, hidden],
                vec![
                    ImportTransform::PadMatrix { rows: padded - row, columns: 0 },
                    ImportTransform::RepeatRows { times: key_heads },
                ],
            )?,
            value: ValueSource::StoredKey,
            key_conv: None,
            value_conv: None,
            key_norm: HeadNorm::Rms(self.latent_rms(layer.weight("attn_kv_a_norm.weight", &[latent])?)),
            value_norm: ValueNorm::None,
            domain: TokenDomain::Token,
            rounding: RowRounding::None,
        };
        let value_rows = product(&[heads, self.value_width])?;
        Ok(Attention {
            heads,
            kv_heads: key_heads,
            width: padded,
            query,
            query_keys,
            gate: AttentionGate::None,
            query_norm: HeadNorm::None,
            history: vec![HistorySource {
                rows: HistoryRows::Own(RowProducer::Projected(rows)),
                reads: HistoryReads::Visible,
            }],
            rotary: Rotary::None,
            relative_bias: None,
            log_scale: None,
            // `1 / sqrt(key_length_mla)`.
            scale: (self.query_width as f64).powf(-0.5),
            media_rows: MediaRowAttention::Causal,
            sinks: AttentionSinks::None,
            // Head h's block of `attn_v_b` [heads, value width, latent] is
            // W_UV_h; its output is gated, then projected.
            output: OutputProjection::GroupedLowRank {
                groups: heads,
                rank: self.value_width,
                a: layer.transformed(
                    "attn_v_b.weight",
                    &[heads, self.value_width, latent],
                    vec![
                        ImportTransform::MergeLeadingAxes,
                        ImportTransform::PadMatrix { rows: 0, columns: padded - latent },
                    ],
                )?,
                b: layer.weight("attn_output.weight", &[hidden, value_rows])?,
                gate: Some(GroupedOutputGate {
                    weight: layer.weight("attn_gate.weight", &[value_rows, hidden])?,
                    function: GateFunction::Sigmoid,
                }),
            },
        })
    }

    fn situ(&self, gate: WeightDescriptor, up: WeightDescriptor) -> FeedForwardUp {
        FeedForwardUp::Gated {
            activation: ActivationFunction::Silu,
            limit: Some(self.situ),
            gate,
            up,
        }
    }

    fn dense(&self, layer: &mut Layer) -> Result<DenseFfn, FamilyError> {
        let (width, hidden) = (self.dense_width, self.hidden);
        Ok(DenseFfn {
            intermediate: width,
            up: self.situ(
                layer.weight("ffn_gate.weight", &[width, hidden])?,
                layer.weight("ffn_up.weight", &[width, hidden])?,
            ),
            down: layer.weight("ffn_down.weight", &[hidden, width])?,
        })
    }

    fn routed(&self, layer: &mut Layer) -> Result<RoutedFfn, FamilyError> {
        let mut weight = |name: &str, shape: &[u64]| layer.weight(name, shape);
        binders::routed(
            &mut weight,
            binders::RoutedForm {
                experts: self.experts,
                selected: self.selected,
                intermediate: self.expert_width,
                hidden: self.hidden,
                shared: Some(self.shared_width),
                score: ScoreFunction::Sigmoid,
                media_bias: false,
                normalization: RouteNormalization::SumPlusEpsilon(binders::ROUTE_EPSILON),
                scale: self.route_scale,
                routed_limit: Some(self.situ),
                shared_limit: Some(self.situ),
            },
        )
    }

    fn feed_forward(&self, layer: &mut Layer, block: u64) -> Result<Operator, FamilyError> {
        Ok(match block < self.dense {
            true => Operator::DenseFfn(Box::new(self.dense(layer)?)),
            false => Operator::RoutedFfn(Box::new(self.routed(layer)?)),
        })
    }

    fn mixer(&self, layer: &mut Layer, mixer: Mixer) -> Result<Operator, FamilyError> {
        Ok(match mixer {
            Mixer::Rda => Operator::GatedDelta(Box::new(self.rda(layer)?)),
            Mixer::Latent => Operator::Attention(Box::new(self.latent(layer)?)),
        })
    }
}

/// One block's weights, bound by their names within the block (`blk.N.`).
struct Layer<'t, 'a> {
    tensors: &'t mut Tensors<'a>,
    prefix: String,
}

impl Layer<'_, '_> {
    fn name(&self, name: &str) -> String {
        format!("{}{name}", self.prefix)
    }

    fn weight(&mut self, name: &str, shape: &[u64]) -> Result<WeightDescriptor, FamilyError> {
        let name = self.name(name);
        Ok(self.tensors.bind(&name, shape)?)
    }

    /// The tensor `name`, stored as `stored`, read through `transforms`.
    fn transformed(
        &mut self,
        name: &str,
        stored: &[u64],
        transforms: Vec<ImportTransform>,
    ) -> Result<WeightDescriptor, FamilyError> {
        let name = self.name(name);
        Ok(self.tensors.bind_transformed(&name, stored, transforms)?)
    }

    /// One weight stored in parts (`Tensors::bind_rows`).
    fn parts(
        &mut self,
        first: (&str, &[u64]),
        appended: &[(&str, &[u64])],
        merge_leading_axes: bool,
    ) -> Result<WeightDescriptor, FamilyError> {
        let first_name = self.name(first.0);
        let names = appended.iter().map(|(name, _)| self.name(name)).collect::<Vec<_>>();
        let appended = names
            .iter()
            .zip(appended)
            .map(|(name, (_, shape))| (name.as_str(), *shape))
            .collect::<Vec<_>>();
        Ok(self.tensors.bind_rows((first_name.as_str(), first.1), &appended, merge_leading_axes)?)
    }
}

/// Each block's mixer, from `attention.head_count_kv`.
fn mixers(m: &Metadata, blocks: u64) -> Result<Vec<Mixer>, FamilyError> {
    let key = m.key("attention.head_count_kv");
    m.layer_counts("attention.head_count_kv", blocks)?
        .into_iter()
        .enumerate()
        .map(|(block, kv)| match kv {
            0 => Ok(Mixer::Rda),
            1 => Ok(Mixer::Latent),
            kv => Err(FamilyError::metadata(&key, format!("{key}: block {block} states {kv} key heads"))),
        })
        .collect()
}

/// The steered layers, refused unless the definition's effort, `max`, steers
/// none of them; their vectors are then left unread.
fn effort(m: &Metadata, tensors: &mut Tensors, blocks: u64) -> Result<(), FamilyError> {
    if m.value("reasoning_effort.alpha").is_none() {
        // A file without effort steering is the model at every effort.
        return Ok(());
    }
    let names = m.strings("reasoning_effort.names")?;
    let alphas = m.layer_numbers("reasoning_effort.alpha", names.len() as u64)?;
    let unsteered = names
        .iter()
        .zip(&alphas)
        .find(|(name, _)| name.as_str() == UNSTEERED_EFFORT)
        .map(|(_, alpha)| *alpha);
    if unsteered != Some(0.0) {
        let key = m.key("reasoning_effort.alpha");
        return Err(FamilyError::metadata(
            &key,
            format!("{key}: effort {UNSTEERED_EFFORT:?} is not unsteered, and per-request steering is not interpreted"),
        ));
    }
    let _ = m.optional_string("reasoning_effort.default")?;
    for layer in m.counts("reasoning_effort.layers")? {
        if layer >= blocks {
            let key = m.key("reasoning_effort.layers");
            return Err(FamilyError::metadata(&key, format!("{key}: layer {layer} is past the last block")));
        }
        tensors.bind_unused(&format!("blk.{layer}.ffn_effort_steer.weight"), &[m.integer("embedding_length")?])?;
    }
    Ok(())
}

fn product(dimensions: &[u64]) -> Result<u64, FamilyError> {
    checked_product(dimensions).map_err(|error| FamilyError::invalid(error.to_string()))
}

/// Inspect already-opened package components. Raon-1 has no projector.
pub fn inspect_components(
    directory: &Directory,
    projector: Option<&Directory>,
    identity: PackageIdentity,
) -> Result<ModelDefinition, FamilyError> {
    recognize(directory)?;
    if projector.is_some() {
        return Err(FamilyError::invalid(format!("{FAMILY_ID} has no image projector")));
    }
    let m = Metadata::new(directory, FAMILY_ID);
    let blocks = m.bounded_block_count("block_count")?;
    let mixers = mixers(&m, blocks)?;
    let geometry = Geometry::read(&m)?;
    let hidden = geometry.hidden;
    let mut tensors = Tensors::new(&m)?;
    effort(&m, &mut tensors, blocks)?;
    let vocabulary = m.vocab_size(tensors.rows("token_embd.weight")?)?;
    let embedding = tensors.bind("token_embd.weight", &[vocabulary, hidden])?;
    let output = tensors.bind("output.weight", &[vocabulary, hidden])?;
    let output_norm = geometry.rms(tensors.bind("output_norm.weight", &[hidden])?);
    let blocks = (0..blocks)
        .map(|block| {
            let layer = &mut Layer {
                tensors: &mut tensors,
                prefix: format!("blk.{block}."),
            };
            let mixer = geometry.mixer(layer, mixers[block as usize])?;
            let feed_forward = geometry.feed_forward(layer, block)?;
            Ok(Block {
                sublayers: vec![
                    geometry.sited(layer, "attn", "attn_norm", mixer)?,
                    geometry.sited(layer, "ffn", "ffn_norm", feed_forward)?,
                ],
                transition: None,
            })
        })
        .collect::<Result<Vec<_>, FamilyError>>()?;
    tensors.finish()?;
    let definition = ModelDefinition {
        family: FamilyId(FAMILY_ID.into()),
        artifact_identity: identity,
        inputs: InputSemantics { coordinate_axes: 1 },
        decoder: Decoder {
            activation_dtype: ActivationDType::BF16,
            hidden,
            vocabulary,
            context_limit: m.integer("context_length")?,
            residual: ResidualForm::HyperConnections(HyperConnections {
                streams: geometry.streams,
                mixing: HyperConnectionMixing::Sinkhorn {
                    iterations: 0,
                    epsilon: m.positive_number("hyper_connection.epsilon")?,
                    norm_epsilon: m.positive_number("hyper_connection.epsilon")?,
                    input: SinkhornInput::OwnSite,
                    form: SinkhornForm::HelmertChart,
                },
            }),
            entry: EntryForm {
                embedding,
                scale: EmbeddingScale::Unit,
                norm: None,
                per_layer: None,
            },
            blocks,
            exit: ExitForm {
                norm: ExitNorm::HyperConnectionHead(HyperConnectionExit {
                    site: ExitSite::Mean,
                    norm: Some(output_norm),
                }),
                output,
                softcap: None,
                unpadded_vocabulary: None,
            },
        },
        head: None,
        vision: None,
        draft: None,
    };
    m.finish()?;
    definition
        .validate()
        .map_err(|error| FamilyError::invalid(error.to_string()))?;
    Ok(definition)
}
