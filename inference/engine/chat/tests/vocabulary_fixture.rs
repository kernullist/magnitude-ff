//! A llama.cpp tokenizer fixture (`models/ggml-vocab-<name>.gguf` with its
//! `.inp` texts and `.out` reference token ids, as `test-tokenizer-0` reads
//! them): the GGUF's byte-level BPE tokenizer reproduces every reference
//! tokenization, special tokens read as text and none added.
//! Run with `MAGNITUDE_TEST_VOCAB=<ggml-vocab-name.gguf> cargo test -p
//! magnitude-chat --test vocabulary_fixture -- --ignored`.
use magnitude_artifacts::Package;
use magnitude_chat::{artifacts::gguf_byte_bpe, ByteBpeTokenizer, SpecialTokens};

const SEPARATOR: &str = "\n__ggml_vocab_test__\n";

#[test]
#[ignore = "needs MAGNITUDE_TEST_VOCAB naming a llama.cpp vocabulary fixture"]
fn the_tokenizer_reproduces_the_reference_tokenizations() {
    let path = std::env::var("MAGNITUDE_TEST_VOCAB").expect("MAGNITUDE_TEST_VOCAB names a fixture");
    let package = Package::open_without_projector(&path).unwrap();
    let tokenizer = ByteBpeTokenizer::new(gguf_byte_bpe(package.tokenizer(), "fixture".into()).unwrap()).unwrap();
    let texts = std::fs::read_to_string(format!("{path}.inp")).unwrap();
    let references = std::fs::read_to_string(format!("{path}.out")).unwrap();
    let mut texts = texts.split(SEPARATOR).collect::<Vec<_>>();
    // The file ends with a separator and no text after it.
    if texts.last().is_some_and(|text| text.trim_end_matches('\n').is_empty()) {
        texts.pop();
    }
    let references = references.lines().collect::<Vec<_>>();
    assert_eq!(texts.len(), references.len(), "texts and references pair up");
    let mut mismatches = Vec::new();
    for (text, reference) in texts.iter().zip(&references) {
        let expected = reference
            .split_whitespace()
            .map(|id| id.parse::<u32>().unwrap())
            .collect::<Vec<_>>();
        let got = tokenizer
            .encode(text, SpecialTokens::Literal)
            .unwrap()
            .into_iter()
            .map(|token| token.0)
            .collect::<Vec<_>>();
        if got != expected {
            mismatches.push(format!("{text:?}: got {got:?}, expected {expected:?}"));
        }
    }
    assert!(mismatches.is_empty(), "{} of {} differ:\n{}", mismatches.len(), texts.len(), mismatches.join("\n"));
}
