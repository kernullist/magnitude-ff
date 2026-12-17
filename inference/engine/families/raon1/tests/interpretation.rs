//! Raon-1 mini's published Q4_K_M file (`KRAFTON/Raon-1-mini-gguf`),
//! interpreted from its header alone. The file is large and not in the
//! repository: the test runs when `MAGNITUDE_RAON1_GGUF` names it.

use magnitude_artifacts::{gguf, ArtifactIdentity, PackageIdentity};
use magnitude_family_contracts::{
    BetaForm, HistoryRows, HistorySource, HyperConnectionMixing, ModelFamily, Operator,
    OutputProjection, QueryKeys, RowProducer,
    ResidualForm, SinkhornForm,
};
use magnitude_family_raon1::Raon1Family;

#[test]
fn published_header_interprets() {
    let Ok(path) = std::env::var("MAGNITUDE_RAON1_GGUF") else {
        eprintln!("MAGNITUDE_RAON1_GGUF is not set; skipped");
        return;
    };
    let directory = gguf::inspect_header(path).unwrap();
    assert!(Raon1Family.recognizes(&directory));
    let identity = PackageIdentity {
        target: ArtifactIdentity([7; 32]),
        projector: None,
    };
    let definition = Raon1Family.inspect(&directory, None, identity).unwrap();
    let decoder = &definition.decoder;
    assert_eq!((decoder.hidden, decoder.vocabulary, decoder.blocks.len()), (2560, 259840, 25));
    let ResidualForm::HyperConnections(form) = &decoder.residual else { panic!("streams") };
    assert!(matches!(
        form.mixing,
        HyperConnectionMixing::Sinkhorn { form: SinkhornForm::HelmertChart, iterations: 0, .. }
    ));
    let mut latent = 0;
    for (block, sublayers) in decoder.blocks.iter().enumerate() {
        match &sublayers.sublayers[0].op {
            Operator::GatedDelta(delta) => {
                assert_eq!(delta.beta_form, BetaForm::WriteGate);
                assert_eq!(delta.beta.shape, vec![80, 2560]);
            }
            Operator::Attention(attention) => {
                latent += 1;
                // Every fourth block from block 3, and the last.
                assert!(block % 4 == 3 || block == 24, "block {block}");
                // The 576-wide latent row (512 + 64) padded to 768; the
                // query heads (192 = 128 absorbed + 64 tail) pass through
                // `attn_k_b` read as [40 * 768, 192].
                assert_eq!(attention.width, 768);
                // The one latent replicated over 5 key heads of 8 query
                // heads each: `attn_kv_a_mqa` [576, 2560] padded and stacked.
                assert_eq!(attention.kv_heads, 5);
                let Some(HistorySource { rows: HistoryRows::Own(RowProducer::Projected(rows)), .. }) =
                    attention.history.first()
                else {
                    panic!("block {block} history {:?}", attention.history);
                };
                assert_eq!(rows.key.shape, vec![5 * 768, 2560]);
                let QueryKeys::Absorbed { weight, width: 192, tail: 256 } = &attention.query_keys else {
                    panic!("block {block} query keys {:?}", attention.query_keys);
                };
                assert_eq!(weight.shape, vec![40 * 768, 192]);
                let OutputProjection::GroupedLowRank { a, .. } = &attention.output else {
                    unreachable!()
                };
                assert_eq!(a.shape, vec![40 * 128, 768]);
                assert!(matches!(
                    attention.output,
                    OutputProjection::GroupedLowRank { groups: 40, rank: 128, gate: Some(_), .. }
                ));
            }
            other => panic!("block {block} mixer {other:?}"),
        }
        let feed_forward = &sublayers.sublayers[1].op;
        assert_eq!(block == 0, matches!(feed_forward, Operator::DenseFfn(_)), "block {block}");
    }
    assert_eq!(latent, 7);
}
