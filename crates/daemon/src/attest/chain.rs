//! A certificate chain up to a root compiled in, and nothing else X.509 allows:
//! no path building, no name constraints, and no address fetched.

use x509_parser::certificate::X509Certificate;
use x509_parser::oid_registry::{
    OID_PKCS1_SHA256WITHRSA, OID_PKCS1_SHA384WITHRSA, OID_SIG_ECDSA_WITH_SHA256, OID_SIG_ECDSA_WITH_SHA384,
};
use x509_parser::pem::parse_x509_pem;
use x509_parser::prelude::FromDer;
use x509_parser::time::ASN1Time;
use x509_parser::x509::SubjectPublicKeyInfo;

use super::Unproven;

/// One certificate, with nothing after it.
pub fn certificate(der: &[u8]) -> Result<X509Certificate<'_>, Unproven> {
    match X509Certificate::from_der(der) {
        Ok(([], cert)) => Ok(cert),
        _ => Err(Unproven("not a certificate")),
    }
}

/// Whether each of `chain` was signed by the next and the last by `root`,
/// whose certificate is PEM: only its key is read. Every signer but the root
/// must be valid at `now_secs`.
pub fn ends_at(chain: &[X509Certificate<'_>], root: &str, now_secs: i64) -> Result<(), Unproven> {
    let now = ASN1Time::from_timestamp(now_secs).map_err(|_| Unproven("no time"))?;
    let (_, pem) = parse_x509_pem(root.as_bytes()).map_err(|_| Unproven("root"))?;
    let root = certificate(&pem.contents)?;
    for (at, cert) in chain.iter().enumerate() {
        let issuer = chain.get(at + 1).unwrap_or(&root);
        if cert.issuer().as_raw() != issuer.subject().as_raw() {
            return Err(Unproven("a certificate isn't the next one's"));
        }
        if at > 0 && !cert.validity().is_valid_at(now) {
            return Err(Unproven("a certificate isn't valid now"));
        }
        signed_by(cert, issuer.public_key())?;
    }
    Ok(())
}

fn signed_by(cert: &X509Certificate<'_>, key: &SubjectPublicKeyInfo<'_>) -> Result<(), Unproven> {
    let taken = [OID_PKCS1_SHA256WITHRSA, OID_PKCS1_SHA384WITHRSA, OID_SIG_ECDSA_WITH_SHA256, OID_SIG_ECDSA_WITH_SHA384];
    // The kind is said twice, and only the inner one is signed.
    if cert.signature_algorithm != cert.tbs_certificate.signature || !taken.contains(&cert.signature_algorithm.algorithm) {
        return Err(Unproven("a signature of a kind not taken"));
    }
    cert.verify_signature(Some(key)).map_err(|_| Unproven("a certificate's signature is wrong"))
}

/// A root's key, as its certificate has it.
pub fn has_key_of(cert: &X509Certificate<'_>, root: &str) -> bool {
    let Ok((_, pem)) = parse_x509_pem(root.as_bytes()) else { return false };
    certificate(&pem.contents).is_ok_and(|root| root.public_key().raw == cert.public_key().raw)
}
