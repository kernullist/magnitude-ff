//! Raon-1 as a registered model family.

use crate::{inspect_components, FAMILY_ID};
use magnitude_artifacts::{gguf::Directory, PackageIdentity};
use magnitude_family_common::TextInput;
use magnitude_family_contracts::{
    FamilyError, FamilyInputAdapter, MarkerTokens, ModelDefinition, ModelFamily,
};

pub struct Raon1Family;

impl ModelFamily for Raon1Family {
    fn name(&self) -> &'static str {
        FAMILY_ID
    }

    fn architectures(&self) -> &'static [&'static str] {
        &[FAMILY_ID]
    }

    fn inspect(
        &self,
        target: &Directory,
        projector: Option<&Directory>,
        identity: PackageIdentity,
    ) -> Result<ModelDefinition, FamilyError> {
        inspect_components(target, projector, identity)
    }

    /// Text only: every token sits at its absolute position (the model has
    /// no positions beyond the order of its rows).
    fn input_adapter(
        &self,
        definition: &ModelDefinition,
        _markers: &dyn MarkerTokens,
    ) -> Result<FamilyInputAdapter, FamilyError> {
        Ok(Box::new(TextInput::new(definition)))
    }

    fn media_placeholder(&self, _definition: &ModelDefinition) -> Option<&'static str> {
        None
    }
}
