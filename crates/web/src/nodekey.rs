//! This browser's node key (ov-779, moved here by ov-1536 when the page
//! stopped loading Tailcat's Go module).
//!
//! The enrollment offer still carries one, and the runner still writes it on
//! the browser's `authorized_keys` line, until Tailcat is deleted. The page no
//! longer dials with it. It is spelled exactly as `crates/tailcat/go` spells
//! one: 32 bytes as unpadded base64url, 43 characters, the private half
//! clamped as WireGuard clamps it.
//!
//! The derivation must never change: a browser that derived its key from its
//! passkey (`vault.ts`) derives it again after its storage is cleared, and it
//! has to be the key it enrolled with.

use base64ct::{Base64UrlUnpadded, Encoding};
use x25519_dalek::{X25519_BASEPOINT_BYTES, x25519};

/// A node key pair, in the 43-character spelling the offer carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeKey {
    pub private: String,
    pub public: String,
}

/// The key pair `seed` makes. A fresh key is this over 32 random bytes.
pub fn from_seed(mut seed: [u8; 32]) -> NodeKey {
    seed[0] &= 248;
    seed[31] = (seed[31] & 127) | 64;
    NodeKey {
        private: Base64UrlUnpadded::encode_string(&seed),
        public: Base64UrlUnpadded::encode_string(&x25519(seed, X25519_BASEPOINT_BYTES)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made by `crates/tailcat/go`'s `nodeKeyFromSeed`, the code this
    /// replaced, from these two seeds.
    #[test]
    fn a_seed_gives_the_key_the_go_module_gave() {
        let counting: [u8; 32] = std::array::from_fn(|i| (i * 7) as u8);
        let falling: [u8; 32] = std::array::from_fn(|i| 0xff - i as u8);
        assert_eq!(
            from_seed(counting),
            NodeKey {
                private: "AAcOFRwjKjE4P0ZNVFtiaXB3foWMk5qhqK-2vcTL0lk".into(),
                public: "F32PIx9sq4nqA_kNLy1T3ZuhPHiUfV2FuD1JRRTgtxQ".into(),
            }
        );
        assert_eq!(
            from_seed(falling),
            NodeKey {
                private: "-P79_Pv6-fj39vX08_Lx8O_u7ezr6uno5-bl5OPi4WA".into(),
                public: "Pry2khSTRNxU5YFgz5C-2e6h3RToHI6R3lV699ev2RU".into(),
            }
        );
    }
}
