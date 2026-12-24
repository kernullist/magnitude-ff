//! Request-local generation controls that restrict selection independently of
//! any output grammar: end-of-generation suppression, the hard reasoning
//! budget and tokens kept out of the answer. All compose with the request's grammar constraint as one
//! [`Constraint`], so every selection path (prefill completion, forced runs,
//! proposals and verification) observes them without a second mechanism.
use crate::{Constraint, TokenId};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, sync::Arc};

/// Whether the model's end-of-generation tokens terminate the request.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndOfGeneration {
    /// A selected stop token finishes the request.
    #[default]
    Stop,
    /// Stop tokens are never selected; the request ends at its token or
    /// context limit (`ignore_eos`).
    Suppress,
}

/// How a request treats reasoning apart from the answer: an engine-enforced
/// cap on reasoning tokens, and tokens only the answer excludes. Reasoning is delimited by the
/// template's start and end tag token sequences; once `tokens` reasoning
/// tokens have been accepted without the model closing reasoning itself, the
/// end sequence is forced. There is no automatic mapping from reasoning effort
/// to a budget: a budget exists only when the caller requested one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReasoningBudget {
    /// `None` leaves reasoning uncapped.
    pub tokens: Option<u32>,
    /// Tokens never selected outside reasoning.
    pub answer_excludes: BTreeSet<TokenId>,
    pub start: Vec<TokenId>,
    pub end: Vec<TokenId>,
    /// What else ends reasoning when the model writes it, such as opening a tool
    /// call. Never forced.
    pub other_ends: Vec<Vec<TokenId>>,
    /// The prompt already opened reasoning (the generation prefix ends with the
    /// start tag), so counting begins with the first generated token.
    pub open: bool,
}

impl ReasoningBudget {
    pub fn validate(&self, vocabulary: usize) -> Result<(), String> {
        if self.tokens == Some(0)
            || self.start.is_empty()
            || self.end.is_empty()
            || self.other_ends.iter().any(Vec::is_empty)
            || self
                .start
                .iter()
                .chain(&self.end)
                .chain(self.other_ends.iter().flatten())
                .chain(&self.answer_excludes)
                .any(|token| token.0 as usize >= vocabulary)
        {
            return Err("reasoning budget requires positive tokens and in-vocabulary tokens and tags".into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    /// Reasoning has not started; the start tag may still open it.
    Before,
    /// Reasoning is open with this many counted tokens.
    Reasoning(u32),
    /// The budget is spent; this many end-tag tokens were already forced.
    Closing(usize),
    /// Reasoning closed; the budget no longer restricts selection.
    After,
}

#[derive(Clone)]
struct Budget {
    spec: Arc<ReasoningBudget>,
    phase: Phase,
    /// Recent tokens, bounded by the longest tag, for tag recognition.
    recent: Vec<TokenId>,
}

impl Budget {
    fn new(spec: ReasoningBudget) -> Self {
        let phase = if spec.open {
            Phase::Reasoning(0)
        } else {
            Phase::Before
        };
        Self {
            spec: Arc::new(spec),
            phase,
            recent: Vec::new(),
        }
    }

    fn forced_token(&self) -> Option<TokenId> {
        match self.phase {
            Phase::Closing(index) => Some(self.spec.end[index]),
            _ => None,
        }
    }

    fn accept(&mut self, token: TokenId) -> Result<(), String> {
        let window = self
            .spec
            .other_ends
            .iter()
            .chain([&self.spec.start, &self.spec.end])
            .map(Vec::len)
            .max()
            .unwrap_or(0);
        self.recent.push(token);
        if self.recent.len() > window {
            self.recent.remove(0);
        }
        self.phase = match self.phase {
            Phase::Before if self.recent.ends_with(&self.spec.start) => {
                self.recent.clear();
                Phase::Reasoning(0)
            }
            Phase::Before => Phase::Before,
            Phase::Reasoning(_) if self.ended() => Phase::After,
            Phase::Reasoning(count) => {
                let count = count.saturating_add(1);
                if self.spec.tokens.is_some_and(|limit| count >= limit) {
                    // A partially emitted end tag is completed, not restarted.
                    let started = (1..self.spec.end.len())
                        .rev()
                        .find(|length| self.recent.ends_with(&self.spec.end[..*length]))
                        .unwrap_or(0);
                    Phase::Closing(started)
                } else {
                    Phase::Reasoning(count)
                }
            }
            Phase::Closing(index) => {
                if token != self.spec.end[index] {
                    return Err("token violates forced reasoning closure".into());
                }
                if index + 1 == self.spec.end.len() {
                    Phase::After
                } else {
                    Phase::Closing(index + 1)
                }
            }
            Phase::After => Phase::After,
        };
        Ok(())
    }

    fn ended(&self) -> bool {
        self.spec
            .other_ends
            .iter()
            .chain([&self.spec.end])
            .any(|end| self.recent.ends_with(end))
    }

    fn reasoning(&self) -> bool {
        matches!(self.phase, Phase::Reasoning(_) | Phase::Closing(_))
    }
}

/// The request's grammar (if any) composed with its generation controls.
pub(crate) struct Controlled {
    inner: Option<Box<dyn Constraint>>,
    permitted: Permitted,
    budget: Option<Budget>,
    vocabulary: usize,
    position: usize,
}

/// What selection may choose, as masks, where the request excludes tokens. Built once: a request may
/// exclude tens of thousands.
#[derive(Clone)]
struct Permitted {
    reasoning: Option<Arc<[u32]>>,
    answer: Option<Arc<[u32]>>,
}

impl Permitted {
    fn at(&self, budget: Option<&Budget>) -> Option<&Arc<[u32]>> {
        if budget.is_some_and(Budget::reasoning) {
            self.reasoning.as_ref()
        } else {
            self.answer.as_ref()
        }
    }

    /// Whether the token is excluded where `budget` stands.
    fn excludes(&self, budget: Option<&Budget>, token: TokenId) -> bool {
        self.at(budget)
            .and_then(|mask| mask.get(token.0 as usize / 32))
            .is_some_and(|word| word & (1 << (token.0 % 32)) == 0)
    }
}

fn is_unconstrained(mask: &[u32], vocabulary: usize) -> bool {
    let full_words = vocabulary / 32;
    let rem = vocabulary % 32;
    mask.len() == vocabulary.div_ceil(32)
        && mask[..full_words].iter().all(|&word| word == u32::MAX)
        && (rem == 0 || {
            let tail = (1u32 << rem) - 1;
            (mask[full_words] & tail) == tail
        })
}

fn full_vocabulary_mask(vocabulary: usize) -> Vec<u32> {
    let mut mask = vec![u32::MAX; vocabulary.div_ceil(32)];
    if vocabulary % 32 != 0 {
        *mask.last_mut().unwrap() = (1u32 << (vocabulary % 32)) - 1;
    }
    mask
}

impl Controlled {
    /// `None` when no control restricts selection, leaving the grammar as is.
    pub(crate) fn compose(
        inner: Option<Box<dyn Constraint>>,
        end_of_generation: EndOfGeneration,
        stop_tokens: &BTreeSet<TokenId>,
        never: &BTreeSet<TokenId>,
        budget: Option<&ReasoningBudget>,
        vocabulary: usize,
    ) -> Result<Option<Box<dyn Constraint>>, String> {
        // The tokens selection excludes: the model's never-selected tokens,
        // plus its stop tokens when end of generation is suppressed.
        let suppressed: BTreeSet<TokenId> = match end_of_generation {
            EndOfGeneration::Suppress => never.union(stop_tokens).copied().collect(),
            EndOfGeneration::Stop => never.clone(),
        };
        if suppressed.is_empty() && budget.is_none() {
            return Ok(inner);
        }
        if let Some(budget) = budget {
            budget.validate(vocabulary)?;
            if budget.end.iter().any(|token| suppressed.contains(token)) {
                return Err("reasoning end tag cannot use a suppressed token".into());
            }
        }
        let position = inner.as_ref().map_or(0, |inner| inner.position());
        let reasoning = (!suppressed.is_empty()).then(|| except(full_vocabulary_mask(vocabulary), &suppressed));
        let answer = match budget {
            Some(budget) if !budget.answer_excludes.is_empty() => {
                let permitted = reasoning.as_ref().map_or_else(|| full_vocabulary_mask(vocabulary), |mask| mask.to_vec());
                Some(except(permitted, &budget.answer_excludes))
            }
            _ => reasoning.clone(),
        };
        Ok(Some(Box::new(Self {
            inner,
            permitted: Permitted { reasoning, answer },
            budget: budget.cloned().map(Budget::new),
            vocabulary,
            position,
        })))
    }
}

fn single(vocabulary: usize, token: TokenId) -> Arc<[u32]> {
    let mut mask = vec![0u32; vocabulary.div_ceil(32)];
    mask[token.0 as usize / 32] |= 1 << (token.0 % 32);
    mask.into()
}

fn same_mask(left: Option<&Arc<[u32]>>, right: Option<&Arc<[u32]>>) -> bool {
    match (left, right) {
        (Some(left), Some(right)) => Arc::ptr_eq(left, right),
        (None, None) => true,
        _ => false,
    }
}

/// What both masks allow, `None` allowing everything; `inner` as it is when it
/// already allows nothing else.
fn restrict(inner: Option<Arc<[u32]>>, permitted: Option<&Arc<[u32]>>) -> Option<Arc<[u32]>> {
    let (inner, permitted) = match (inner, permitted) {
        (None, permitted) => return permitted.cloned(),
        (inner, None) => return inner,
        (Some(inner), Some(permitted)) => (inner, permitted),
    };
    if inner.iter().zip(permitted.iter()).all(|(inner, permitted)| inner & !permitted == 0) {
        return Some(inner);
    }
    Some(inner.iter().zip(permitted.iter()).map(|(inner, permitted)| inner & permitted).collect())
}

fn except(mut mask: Vec<u32>, tokens: &BTreeSet<TokenId>) -> Arc<[u32]> {
    for token in tokens {
        if let Some(word) = mask.get_mut(token.0 as usize / 32) {
            *word &= !(1 << (token.0 % 32));
        }
    }
    mask.into()
}

impl Constraint for Controlled {
    fn position(&self) -> usize {
        self.position
    }

    fn fork(&self) -> Box<dyn Constraint> {
        Box::new(Self {
            inner: self.inner.as_ref().map(|inner| inner.fork()),
            permitted: self.permitted.clone(),
            budget: self.budget.clone(),
            vocabulary: self.vocabulary,
            position: self.position,
        })
    }

    fn stage(&self, tokens: &[TokenId]) -> Result<Box<dyn Constraint>, String> {
        let mut budget = self.budget.clone();
        for token in tokens {
            if self.permitted.excludes(budget.as_ref(), *token) {
                return Err("suppressed token was selected".into());
            }
            if let Some(budget) = budget.as_mut() {
                budget.accept(*token)?;
            }
        }
        let inner = self
            .inner
            .as_ref()
            .map(|inner| inner.stage(tokens))
            .transpose()?;
        Ok(Box::new(Self {
            inner,
            permitted: self.permitted.clone(),
            budget,
            vocabulary: self.vocabulary,
            position: self.position + tokens.len(),
        }))
    }

    fn forced(&self, limit: usize) -> Result<Vec<TokenId>, String> {
        if limit == 0 {
            return Err("forced-token allowance must be positive".into());
        }
        if let Some(budget) = &self.budget {
            if let Phase::Closing(index) = budget.phase {
                let closing = &budget.spec.end[index..];
                let count = closing.len().min(limit);
                let Some(inner) = &self.inner else {
                    return Ok(closing[..count].to_vec());
                };
                let mut admitted = Vec::with_capacity(count);
                let mut current: Option<Box<dyn Constraint>> = None;
                for &token in &closing[..count] {
                    let state = current.as_deref().unwrap_or(inner.as_ref());
                    match state.stage(&[token]) {
                        Ok(next) => {
                            admitted.push(token);
                            current = Some(next);
                        }
                        Err(_) => break,
                    }
                }
                return Ok(admitted);
            }
        }
        let Some(inner) = &self.inner else {
            return Ok(Vec::new());
        };
        let mut forced = inner.forced(limit)?;
        // Only what the controls admit unchanged stays forced.
        let mut budget = self.budget.clone();
        let admitted = forced
            .iter()
            .take_while(|token| {
                !self.permitted.excludes(budget.as_ref(), **token)
                    && budget.as_mut().is_none_or(|budget| {
                        budget.forced_token().is_none() && budget.accept(**token).is_ok()
                    })
            })
            .count();
        forced.truncate(admitted);
        Ok(forced)
    }

    fn mask(&self) -> Result<Arc<[u32]>, String> {
        if let Some(token) = self.budget.as_ref().and_then(Budget::forced_token) {
            if let Some(inner) = &self.inner {
                let inner_mask = inner.mask()?;
                let word = token.0 as usize / 32;
                let bit = 1u32 << (token.0 % 32);
                if inner_mask.get(word).is_none_or(|bits| *bits & bit == 0) {
                    return Ok(vec![0u32; self.vocabulary.div_ceil(32)].into());
                }
            }
            return Ok(single(self.vocabulary, token));
        }
        match (&self.inner, self.permitted.at(self.budget.as_ref())) {
            (None, Some(permitted)) => Ok(Arc::clone(permitted)),
            (None, None) => Ok(full_vocabulary_mask(self.vocabulary).into()),
            (Some(inner), None) => inner.mask(),
            (Some(inner), Some(permitted)) => Ok(inner
                .mask()?
                .iter()
                .zip(permitted.iter())
                .map(|(inner, permitted)| inner & permitted)
                .collect()),
        }
    }

    fn preview_masks(&self, proposal: &[TokenId]) -> Result<Vec<Option<Arc<[u32]>>>, String> {
        let Some(inner) = &self.inner else {
            let mut masks = Vec::with_capacity(proposal.len() + 1);
            let mut budget = self.budget.clone();
            for row in 0..=proposal.len() {
                let row_mask = match budget.as_ref().and_then(Budget::forced_token) {
                    Some(token) => Some(single(self.vocabulary, token)),
                    None => self.permitted.at(budget.as_ref()).cloned(),
                };
                masks.push(row_mask);
                if row < proposal.len() {
                    let token = proposal[row];
                    let rejected = self.permitted.excludes(budget.as_ref(), token)
                        || budget
                            .as_mut()
                            .is_some_and(|budget| budget.accept(token).is_err());
                    if rejected {
                        let frozen = masks.last().cloned().unwrap();
                        masks.resize(proposal.len() + 1, frozen);
                        break;
                    }
                }
            }
            return Ok(masks);
        };

        // The longest outer-valid prefix, and whether what the controls permit
        // changes anywhere along it: the reasoning budget enters
        // `Phase::Closing`, or reasoning ends and the answer excludes more.
        // Where it does not, restricting `inner.preview_masks` is bit-exact.
        let permitted = self.permitted.at(self.budget.as_ref());
        let mut valid_outer = 0;
        let mut changes = self
            .budget
            .as_ref()
            .and_then(Budget::forced_token)
            .is_some();
        let mut budget_preview = self.budget.clone();
        for &token in proposal {
            if self.permitted.excludes(budget_preview.as_ref(), token) {
                break;
            }
            if let Some(budget) = budget_preview.as_mut() {
                if budget.accept(token).is_err() {
                    break;
                }
                if budget.forced_token().is_some() {
                    changes = true;
                }
            }
            if !same_mask(self.permitted.at(budget_preview.as_ref()), permitted) {
                changes = true;
            }
            valid_outer += 1;
        }

        if changes {
            // Run the exact `fork` + `stage` preview so budget transitions
            // freeze at the exact point `inner` rejects, and closing tokens
            // intersect with `inner`'s mask.
            let mut masks = Vec::with_capacity(proposal.len() + 1);
            if proposal.is_empty() {
                let mask = self.mask()?;
                masks.push((!is_unconstrained(&mask, self.vocabulary)).then_some(mask));
                return Ok(masks);
            }
            let mut preview = self.fork();
            let mut poisoned = false;
            for row in 0..=proposal.len() {
                let mask = preview.mask()?;
                masks.push((!is_unconstrained(&mask, self.vocabulary)).then_some(mask));
                if row < proposal.len() && !poisoned {
                    match preview.stage(&proposal[row..row + 1]) {
                        Ok(next) if next.position() == preview.position() + 1 => preview = next,
                        Ok(_) => {
                            return Err("constraint preview advanced to an invalid position".into());
                        }
                        Err(_) => poisoned = true,
                    }
                }
            }
            return Ok(masks);
        }

        let inner_masks = inner.preview_masks(&proposal[..valid_outer])?;
        if inner_masks.len() != valid_outer + 1 {
            return Err("constraint preview returned the wrong number of masks".into());
        }
        let mut masks = Vec::with_capacity(proposal.len() + 1);
        let mut last: Option<(Option<Arc<[u32]>>, Option<Arc<[u32]>>)> = None;
        for inner_mask in inner_masks {
            let applied = match &last {
                Some((inner, applied)) if same_mask(inner.as_ref(), inner_mask.as_ref()) => {
                    applied.clone()
                }
                _ => {
                    let applied = restrict(inner_mask.clone(), permitted);
                    last = Some((inner_mask, applied.clone()));
                    applied
                }
            };
            masks.push(applied);
        }
        if masks.len() < proposal.len() + 1 {
            let frozen = masks.last().cloned().unwrap();
            masks.resize(proposal.len() + 1, frozen);
        }
        Ok(masks)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed(mask: &[u32]) -> Vec<u32> {
        (0..mask.len() as u32 * 32)
            .filter(|id| mask[*id as usize / 32] & (1 << (id % 32)) != 0)
            .collect()
    }

    fn budget(tokens: u32, open: bool) -> ReasoningBudget {
        ReasoningBudget {
            tokens: Some(tokens),
            answer_excludes: BTreeSet::new(),
            start: vec![TokenId(10)],
            end: vec![TokenId(11), TokenId(12)],
            other_ends: Vec::new(),
            open,
        }
    }

    fn controlled(
        end_of_generation: EndOfGeneration,
        budget: Option<ReasoningBudget>,
    ) -> Box<dyn Constraint> {
        Controlled::compose(
            None,
            end_of_generation,
            &BTreeSet::from([TokenId(13)]),
            &BTreeSet::new(),
            budget.as_ref(),
            14,
        )
        .unwrap()
        .unwrap()
    }

    #[test]
    fn uncontrolled_requests_keep_their_grammar_untouched() {
        assert!(Controlled::compose(
            None,
            EndOfGeneration::Stop,
            &BTreeSet::from([TokenId(13)]),
            &BTreeSet::new(),
            None,
            14
        )
        .unwrap()
        .is_none());
    }

    #[test]
    fn never_selected_tokens_are_masked_whether_or_not_generation_can_end() {
        for end_of_generation in [EndOfGeneration::Stop, EndOfGeneration::Suppress] {
            let state = Controlled::compose(
                None,
                end_of_generation,
                &BTreeSet::from([TokenId(13)]),
                &BTreeSet::from([TokenId(3), TokenId(7)]),
                None,
                14,
            )
            .unwrap()
            .unwrap();
            let mut expected: Vec<u32> = (0..14).filter(|id| ![3, 7].contains(id)).collect();
            if end_of_generation == EndOfGeneration::Suppress {
                expected.retain(|id| *id != 13);
            }
            assert_eq!(allowed(&state.mask().unwrap()), expected);
            assert!(state.stage(&[TokenId(7)]).is_err());
        }
    }

    #[test]
    fn suppression_removes_only_stop_tokens_from_selection() {
        let state = controlled(EndOfGeneration::Suppress, None);
        assert_eq!(allowed(&state.mask().unwrap()), (0..13).collect::<Vec<_>>());
        assert!(state.stage(&[TokenId(13)]).is_err());
        assert_eq!(state.stage(&[TokenId(1)]).unwrap().position(), 1);
    }

    #[test]
    fn spent_open_budget_forces_the_end_tag_then_releases_selection() {
        let mut state = controlled(EndOfGeneration::Stop, Some(budget(2, true)));
        state = state.stage(&[TokenId(1)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()).len(), 14);
        state = state.stage(&[TokenId(2)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()), vec![11]);
        assert_eq!(state.forced(8).unwrap(), vec![TokenId(11), TokenId(12)]);
        assert!(state.stage(&[TokenId(3)]).is_err());
        state = state.stage(&[TokenId(11), TokenId(12)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()).len(), 14);
        assert_eq!(state.position(), 4);
    }

    #[test]
    fn budget_counts_only_after_the_model_opens_reasoning() {
        let mut state = controlled(EndOfGeneration::Stop, Some(budget(1, false)));
        state = state.stage(&[TokenId(1), TokenId(2)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()).len(), 14);
        state = state.stage(&[TokenId(10), TokenId(4)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()), vec![11]);
    }

    #[test]
    fn model_closing_reasoning_within_budget_ends_the_restriction() {
        let mut state = controlled(EndOfGeneration::Stop, Some(budget(3, true)));
        state = state
            .stage(&[TokenId(1), TokenId(11), TokenId(12), TokenId(5), TokenId(6)])
            .unwrap();
        assert_eq!(allowed(&state.mask().unwrap()).len(), 14);
    }

    #[test]
    fn a_partially_emitted_end_tag_is_completed_when_the_budget_runs_out() {
        let mut state = controlled(EndOfGeneration::Stop, Some(budget(2, true)));
        state = state.stage(&[TokenId(1), TokenId(11)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()), vec![12]);
    }

    #[test]
    fn overlapping_start_and_end_tags_do_not_prematurely_close_reasoning() {
        // Start tag [10, 11] overlaps end tag [11, 12]: emitting 12 right after
        // the start tag must count as a reasoning token, not close reasoning.
        let overlapping = ReasoningBudget {
            tokens: Some(2),
            answer_excludes: BTreeSet::new(),
            start: vec![TokenId(10), TokenId(11)],
            end: vec![TokenId(11), TokenId(12)],
            other_ends: Vec::new(),
            open: false,
        };
        let mut state = controlled(EndOfGeneration::Stop, Some(overlapping));
        state = state.stage(&[TokenId(10), TokenId(11), TokenId(12)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()).len(), 14);
        // One more reasoning token spends the budget and forces [11, 12].
        state = state.stage(&[TokenId(4)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()), vec![11]);
        assert_eq!(state.forced(4).unwrap(), vec![TokenId(11), TokenId(12)]);
    }

    #[test]
    fn tokens_only_the_answer_excludes_stay_free_while_reasoning() {
        let answer_only = |tokens, open| ReasoningBudget {
            answer_excludes: BTreeSet::from([TokenId(3)]),
            tokens,
            ..budget(1, open)
        };
        let everything = 14;
        let mut state = controlled(EndOfGeneration::Stop, Some(answer_only(None, true)));
        for _ in 0..50 {
            state = state.stage(&[TokenId(3), TokenId(4)]).unwrap();
            assert_eq!(allowed(&state.mask().unwrap()).len(), everything);
        }
        // One run may cross from reasoning into the answer.
        assert!(state.stage(&[TokenId(3), TokenId(11), TokenId(12), TokenId(3)]).is_err());
        state = state.stage(&[TokenId(3), TokenId(11), TokenId(12)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()).len(), everything - 1);
        assert!(state.stage(&[TokenId(3)]).is_err());

        // An answer without reasoning is restricted from its first token.
        let state = controlled(EndOfGeneration::Stop, Some(answer_only(None, false)));
        assert_eq!(allowed(&state.mask().unwrap()).len(), everything - 1);
        let state = state.stage(&[TokenId(10), TokenId(3)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()).len(), everything);

        // A cap still closes reasoning.
        let state = controlled(EndOfGeneration::Stop, Some(answer_only(Some(1), true)));
        let state = state.stage(&[TokenId(3)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()), vec![11]);
    }

    #[test]
    fn whatever_else_ends_reasoning_starts_the_answer_and_is_never_forced() {
        let ending = |tokens| ReasoningBudget {
            answer_excludes: BTreeSet::from([TokenId(3)]),
            other_ends: vec![vec![TokenId(7), TokenId(8), TokenId(9)]],
            ..budget(tokens, true)
        };
        let state = controlled(EndOfGeneration::Stop, Some(ending(4)));
        let state = state
            .stage(&[TokenId(3), TokenId(7), TokenId(8), TokenId(9)])
            .unwrap();
        assert!(state.stage(&[TokenId(3)]).is_err());
        // The spent cap no longer closes what is already closed.
        let state = state.stage(&[TokenId(1), TokenId(2)]).unwrap();
        assert_eq!(allowed(&state.mask().unwrap()).len(), 13);

        let state = controlled(EndOfGeneration::Stop, Some(ending(1)));
        let state = state.stage(&[TokenId(3)]).unwrap();
        assert_eq!(state.forced(4).unwrap(), vec![TokenId(11), TokenId(12)]);
    }

    #[derive(Clone)]
    struct AllowSet {
        allowed: BTreeSet<TokenId>,
        vocabulary: usize,
        position: usize,
    }

    impl Constraint for AllowSet {
        fn position(&self) -> usize {
            self.position
        }
        fn fork(&self) -> Box<dyn Constraint> {
            Box::new(self.clone())
        }
        fn stage(&self, tokens: &[TokenId]) -> Result<Box<dyn Constraint>, String> {
            if tokens.iter().any(|token| !self.allowed.contains(token)) {
                return Err("token rejected by inner constraint".into());
            }
            Ok(Box::new(Self {
                position: self.position + tokens.len(),
                ..self.clone()
            }))
        }
        fn forced(&self, _limit: usize) -> Result<Vec<TokenId>, String> {
            Ok(Vec::new())
        }
        fn mask(&self) -> Result<Arc<[u32]>, String> {
            let mut mask = vec![0u32; self.vocabulary.div_ceil(32)];
            for token in &self.allowed {
                mask[token.0 as usize / 32] |= 1 << (token.0 % 32);
            }
            Ok(mask.into())
        }
    }

    #[test]
    fn closing_budget_intersects_forced_tokens_and_mask_with_inner_constraint() {
        let compose = |allowed_tokens: &[u32]| {
            let inner = AllowSet {
                allowed: allowed_tokens.iter().copied().map(TokenId).collect(),
                vocabulary: 14,
                position: 0,
            };
            Controlled::compose(
                Some(Box::new(inner)),
                EndOfGeneration::Stop,
                &BTreeSet::from([TokenId(13)]),
                &BTreeSet::new(),
                Some(&budget(1, true)),
                14,
            )
            .unwrap()
            .unwrap()
        };

        // Inner admits the entire end tag [11, 12].
        let state = compose(&[1, 11, 12]).stage(&[TokenId(1)]).unwrap();
        assert_eq!(state.forced(8).unwrap(), vec![TokenId(11), TokenId(12)]);
        assert_eq!(allowed(&state.mask().unwrap()), vec![11]);

        // Inner admits only the first end-tag token 11, rejecting 12.
        let state = compose(&[1, 11]).stage(&[TokenId(1)]).unwrap();
        assert_eq!(state.forced(8).unwrap(), vec![TokenId(11)]);
        assert_eq!(allowed(&state.mask().unwrap()), vec![11]);
        let state = state.stage(&[TokenId(11)]).unwrap();
        assert!(state.forced(8).unwrap().is_empty());
        assert!(allowed(&state.mask().unwrap()).is_empty());

        // Inner rejects the first end-tag token 11 outright.
        let state = compose(&[1, 2]).stage(&[TokenId(1)]).unwrap();
        assert!(state.forced(8).unwrap().is_empty());
        assert!(allowed(&state.mask().unwrap()).is_empty());
    }

    fn reference_controlled_preview(
        constraint: &dyn Constraint,
        proposal: &[TokenId],
    ) -> Vec<Vec<u32>> {
        let mut preview = constraint.fork();
        let mut poisoned = false;
        let mut out = Vec::with_capacity(proposal.len() + 1);
        for row in 0..=proposal.len() {
            out.push(preview.mask().unwrap().to_vec());
            if row < proposal.len() && !poisoned {
                match preview.stage(&proposal[row..row + 1]) {
                    Ok(next) => preview = next,
                    Err(_) => poisoned = true,
                }
            }
        }
        out
    }

    fn expand_controlled(masks: &[Option<Arc<[u32]>>], vocabulary: usize) -> Vec<Vec<u32>> {
        let full = full_vocabulary_mask(vocabulary);
        masks
            .iter()
            .map(|entry| match entry {
                Some(bits) => bits.to_vec(),
                None => full.clone(),
            })
            .collect()
    }

    #[test]
    fn controlled_preview_masks_matches_fork_stage_under_suppression_and_budget() {
        let stops = BTreeSet::from([TokenId(13)]);
        let never = BTreeSet::from([TokenId(7)]);
        let vocab = 14;

        // 1. Budget-only (no inner, no suppression): unconstrained rows return None,
        //    closing rows return single end-tag token, wrong token freezes preview.
        let budget_only = controlled(EndOfGeneration::Stop, Some(budget(2, true)));
        let proposal = [TokenId(1), TokenId(2), TokenId(11), TokenId(12), TokenId(3)];
        let preview = budget_only.preview_masks(&proposal).unwrap();
        assert!(preview[0].is_none());
        assert!(preview[1].is_none());
        assert_eq!(allowed(preview[2].as_ref().unwrap()), vec![11]);
        assert_eq!(allowed(preview[3].as_ref().unwrap()), vec![12]);
        assert!(preview[4].is_none());
        assert!(preview[5].is_none());
        assert_eq!(
            expand_controlled(&preview, vocab),
            reference_controlled_preview(budget_only.as_ref(), &proposal)
        );
        // Wrong token while closing freezes at the closing mask.
        let bad_close = [TokenId(1), TokenId(2), TokenId(5), TokenId(12)];
        assert_eq!(
            expand_controlled(&budget_only.preview_masks(&bad_close).unwrap(), vocab),
            reference_controlled_preview(budget_only.as_ref(), &bad_close)
        );

        // 2. EOG suppression + never tokens + inner constraint:
        //    suppressed token mid-proposal freezes, inner-rejected token mid-proposal freezes.
        let inner = AllowSet {
            allowed: [1, 2, 7, 11, 12, 13].into_iter().map(TokenId).collect(),
            vocabulary: vocab,
            position: 0,
        };
        let with_inner = Controlled::compose(
            Some(Box::new(inner)),
            EndOfGeneration::Suppress,
            &stops,
            &never,
            Some(&budget(2, true)),
            vocab,
        )
        .unwrap()
        .unwrap();
        // 3. Tokens only the answer excludes, with and without an inner constraint:
        //    the masks change where reasoning ends, and freeze where a token is refused.
        for inner in [None, Some(AllowSet {
            allowed: [1, 2, 3, 11, 12].into_iter().map(TokenId).collect(),
            vocabulary: vocab,
            position: 0,
        })] {
            let answer_only = Controlled::compose(
                inner.map(|inner| Box::new(inner) as Box<dyn Constraint>),
                EndOfGeneration::Stop,
                &stops,
                &never,
                Some(&ReasoningBudget {
                    tokens: None,
                    answer_excludes: BTreeSet::from([TokenId(3)]),
                    ..budget(1, true)
                }),
                vocab,
            )
            .unwrap()
            .unwrap();
            for proposal in [
                vec![TokenId(3), TokenId(1), TokenId(3)],
                vec![TokenId(3), TokenId(11), TokenId(12), TokenId(1), TokenId(2)],
                vec![TokenId(3), TokenId(11), TokenId(12), TokenId(3), TokenId(1)],
                vec![TokenId(5), TokenId(11), TokenId(12), TokenId(1)],
            ] {
                assert_eq!(
                    expand_controlled(&answer_only.preview_masks(&proposal).unwrap(), vocab),
                    reference_controlled_preview(answer_only.as_ref(), &proposal),
                    "mismatch for proposal {proposal:?}"
                );
            }
        }
        for proposal in [
            vec![TokenId(1)],                                           // stays in Reasoning (fast path)
            vec![TokenId(1), TokenId(7), TokenId(2)],                   // hits suppressed token 7
            vec![TokenId(1), TokenId(13), TokenId(2)],                  // hits suppressed stop 13
            vec![TokenId(4), TokenId(1), TokenId(2)],                   // inner rejects 4 BEFORE budget expires!
            vec![TokenId(1), TokenId(2), TokenId(11), TokenId(12)],     // crosses Closing with inner
            vec![TokenId(1), TokenId(2), TokenId(5), TokenId(12)],      // wrong closing token with inner
        ] {
            let actual = expand_controlled(&with_inner.preview_masks(&proposal).unwrap(), vocab);
            let expected = reference_controlled_preview(with_inner.as_ref(), &proposal);
            assert_eq!(actual, expected, "mismatch for proposal {proposal:?}");
        }
    }
}
