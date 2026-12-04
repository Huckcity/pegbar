//! Licences and what each tier allows.
//!
//! A licence key is `PEGBAR1.<payload>.<signature>` where `payload` is the base64url (no
//! padding) of the [`Licence`] as camelCase JSON, and `signature` is the base64url (no padding)
//! Ed25519 signature over the ASCII bytes of `payload`. The signing key lives only in the
//! licence Worker; this module verifies, so it can ship in the browser build and in the CLI.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};

use crate::error::{PegbarError, Result};

/// The prefix every licence key starts with.
pub const LICENCE_PREFIX: &str = "PEGBAR1";

/// What a buyer has.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tier {
    /// The free tier.
    Free,
    /// The one-off licence.
    Pro,
    /// The per-seat subscription.
    Studio,
}

/// A licence as it is signed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Licence {
    /// A unique id, so a licence can be revoked.
    pub id: String,
    /// The tier bought.
    pub tier: Tier,
    /// Who bought it: an email address or an account id.
    pub subject: String,
    /// How many seats.
    pub seats: u32,
    /// Unix seconds when it was issued.
    pub issued_unix: i64,
    /// Unix seconds when it stops working; `None` is perpetual.
    pub expires_unix: Option<i64>,
}

/// What a tier allows. The engine checks these; the application shows them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entitlements {
    /// The tier these come from.
    pub tier: Tier,
    /// The tallest export allowed, in pixels.
    pub max_export_height: u32,
    /// Whether exports carry the free tier's mark.
    pub watermark: bool,
    /// Whether the desktop application is unlocked.
    pub desktop: bool,
    /// Whether scripting and plugins are unlocked.
    pub scripting: bool,
    /// Whether shared libraries and review links are unlocked.
    pub studio: bool,
    /// Hosted storage in bytes.
    pub max_hosted_bytes: u64,
    /// Seats.
    pub seats: u32,
}

impl Entitlements {
    /// What a tier allows for `seats` seats.
    pub fn for_tier(tier: Tier, seats: u32) -> Self {
        let seats = seats.max(1);
        match tier {
            Tier::Free => Entitlements {
                tier,
                max_export_height: 720,
                watermark: true,
                desktop: false,
                scripting: false,
                studio: false,
                max_hosted_bytes: 100 * 1024 * 1024,
                seats: 1,
            },
            Tier::Pro => Entitlements {
                tier,
                max_export_height: 2160,
                watermark: false,
                desktop: true,
                scripting: true,
                studio: false,
                max_hosted_bytes: 1024 * 1024 * 1024,
                seats: 1,
            },
            Tier::Studio => Entitlements {
                tier,
                max_export_height: 4320,
                watermark: false,
                desktop: true,
                scripting: true,
                studio: true,
                max_hosted_bytes: 100 * 1024 * 1024 * 1024 * u64::from(seats),
                seats,
            },
        }
    }

    /// The free tier.
    pub fn free() -> Self {
        Entitlements::for_tier(Tier::Free, 1)
    }

    /// What a licence allows right now. An expired licence allows what the free tier allows.
    pub fn for_licence(licence: &Licence, now_unix: i64) -> Self {
        if licence.expires_unix.is_some_and(|at| now_unix > at) {
            return Entitlements::free();
        }
        Entitlements::for_tier(licence.tier, licence.seats)
    }

    /// True when an export of this height is allowed.
    pub fn allows_height(&self, height: u32) -> bool {
        height <= self.max_export_height
    }

    /// Error unless an export of this height is allowed.
    pub fn check_height(&self, height: u32) -> Result<()> {
        if self.allows_height(height) {
            Ok(())
        } else {
            Err(PegbarError::Licence(format!(
                "{} exports are limited to {} lines; this one is {}",
                tier_name(self.tier),
                self.max_export_height,
                height
            )))
        }
    }

    /// Error unless the desktop application is unlocked.
    pub fn check_desktop(&self) -> Result<()> {
        if self.desktop {
            Ok(())
        } else {
            Err(PegbarError::Licence(
                "the desktop application needs a Pro or Studio licence".to_string(),
            ))
        }
    }

    /// Error unless scripting is unlocked.
    pub fn check_scripting(&self) -> Result<()> {
        if self.scripting {
            Ok(())
        } else {
            Err(PegbarError::Licence(
                "scripting and plugins need a Pro or Studio licence".to_string(),
            ))
        }
    }
}

fn tier_name(tier: Tier) -> &'static str {
    match tier {
        Tier::Free => "Free",
        Tier::Pro => "Pro",
        Tier::Studio => "Studio",
    }
}

/// The base64url payload for a licence: what the licence Worker signs.
pub fn encode_payload(licence: &Licence) -> Result<String> {
    let json = serde_json::to_vec(licence).map_err(|e| PegbarError::internal(e.to_string()))?;
    Ok(URL_SAFE_NO_PAD.encode(json))
}

/// Verify a licence key against a public key and return the licence. An expired licence is an
/// error, so the application can say so rather than silently downgrade.
pub fn verify(key: &str, public_key: &[u8; 32], now_unix: i64) -> Result<Licence> {
    let mut parts = key.trim().split('.');
    let prefix = parts.next().unwrap_or_default();
    let payload = parts.next().unwrap_or_default();
    let signature = parts.next().unwrap_or_default();
    if prefix != LICENCE_PREFIX
        || payload.is_empty()
        || signature.is_empty()
        || parts.next().is_some()
    {
        return Err(PegbarError::Licence(
            "this is not a Pegbar licence key".to_string(),
        ));
    }
    let verifying = VerifyingKey::from_bytes(public_key)
        .map_err(|_| PegbarError::Licence("the public key is not valid".to_string()))?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(signature)
        .map_err(|_| PegbarError::Licence("the licence key is damaged".to_string()))?;
    let sig = Signature::from_slice(&sig_bytes)
        .map_err(|_| PegbarError::Licence("the licence key is damaged".to_string()))?;
    verifying
        .verify(payload.as_bytes(), &sig)
        .map_err(|_| PegbarError::Licence("this licence key is not valid".to_string()))?;
    let json = URL_SAFE_NO_PAD
        .decode(payload)
        .map_err(|_| PegbarError::Licence("the licence key is damaged".to_string()))?;
    let licence: Licence = serde_json::from_slice(&json)
        .map_err(|_| PegbarError::Licence("the licence key is damaged".to_string()))?;
    if licence.expires_unix.is_some_and(|at| now_unix > at) {
        return Err(PegbarError::Licence(
            "this licence has expired; renew it to keep Pro features".to_string(),
        ));
    }
    Ok(licence)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn keypair() -> (SigningKey, [u8; 32]) {
        let signing = SigningKey::from_bytes(&[7u8; 32]);
        let public = signing.verifying_key().to_bytes();
        (signing, public)
    }

    fn issue(signing: &SigningKey, licence: &Licence) -> String {
        let payload = encode_payload(licence).expect("payload");
        let sig = signing.sign(payload.as_bytes());
        format!(
            "{LICENCE_PREFIX}.{payload}.{}",
            URL_SAFE_NO_PAD.encode(sig.to_bytes())
        )
    }

    fn licence() -> Licence {
        Licence {
            id: "lic_test".to_string(),
            tier: Tier::Pro,
            subject: "buyer@example.com".to_string(),
            seats: 1,
            issued_unix: 1_800_000_000,
            expires_unix: None,
        }
    }

    #[test]
    fn a_signed_key_verifies() {
        let (signing, public) = keypair();
        let key = issue(&signing, &licence());
        let back = verify(&key, &public, 1_800_000_100).expect("verifies");
        assert_eq!(back, licence());
    }

    #[test]
    fn a_tampered_key_is_refused() {
        let (signing, public) = keypair();
        let key = issue(&signing, &licence());
        let mut parts: Vec<&str> = key.split('.').collect();
        let other = encode_payload(&Licence {
            tier: Tier::Studio,
            ..licence()
        })
        .expect("payload");
        parts[1] = &other;
        let tampered = parts.join(".");
        assert!(verify(&tampered, &public, 0).is_err());
    }

    #[test]
    fn another_key_pair_is_refused() {
        let (signing, _) = keypair();
        let other = SigningKey::from_bytes(&[9u8; 32]);
        let key = issue(&signing, &licence());
        assert!(verify(&key, &other.verifying_key().to_bytes(), 0).is_err());
    }

    #[test]
    fn an_expired_key_is_an_error_and_falls_back_to_free() {
        let (signing, public) = keypair();
        let expired = Licence {
            expires_unix: Some(1_800_000_000),
            ..licence()
        };
        let key = issue(&signing, &expired);
        assert!(verify(&key, &public, 1_800_000_001).is_err());
        let entitlements = Entitlements::for_licence(&expired, 1_800_000_001);
        assert_eq!(entitlements.tier, Tier::Free);
        assert!(entitlements.watermark);
    }

    #[test]
    fn malformed_keys_are_refused() {
        let (_, public) = keypair();
        for key in ["", "nope", "PEGBAR1..", "PEGBAR1.abc", "PEGBAR2.a.b"] {
            assert!(
                verify(key, &public, 0).is_err(),
                "{key:?} should be refused"
            );
        }
    }

    #[test]
    fn tiers_gate_height_and_features() {
        let free = Entitlements::free();
        assert!(free.check_height(720).is_ok());
        assert!(free.check_height(1080).is_err());
        assert!(free.check_desktop().is_err());
        let pro = Entitlements::for_tier(Tier::Pro, 1);
        assert!(pro.check_height(2160).is_ok());
        assert!(pro.check_height(4320).is_err());
        assert!(pro.check_desktop().is_ok());
        assert!(pro.check_scripting().is_ok());
        let studio = Entitlements::for_tier(Tier::Studio, 3);
        assert!(studio.check_height(4320).is_ok());
        assert_eq!(studio.seats, 3);
    }
}
