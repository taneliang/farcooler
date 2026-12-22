package dev.farcooler.testprovider;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;

/**
 * A software authenticator's WebAuthn answers, for the test passkey provider
 * (ov-2043): the JSON a phone's provider gives Credential Manager.
 *
 * It asks nobody anything, yet its authenticator data says the person was
 * present and verified, so it is for an emulator with nobody at it. It does
 * not check that the site's assetlinks.json lists the calling app, which
 * Google's provider does.
 *
 * Nothing of Android here, so test/passkey-provider.test.mjs runs it as it is:
 *
 *   java Authenticator.java RP_ID ORIGIN PACKAGE CREATE_CHALLENGE GET_CHALLENGE
 */
final class Authenticator {
  private static final int PRESENT = 0x01, VERIFIED = 0x04, ATTESTED = 0x40;

  private Authenticator() {}

  static String b64url(byte[] bytes) {
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
  }

  static byte[] sha256(byte[] bytes) throws Exception {
    return MessageDigest.getInstance("SHA-256").digest(bytes);
  }

  static byte[] newId() {
    byte[] id = new byte[16];
    new SecureRandom().nextBytes(id);
    return id;
  }

  /** The origin of an app signed with the certificate {@code der}. */
  static String originOf(byte[] der) throws Exception {
    return "android:apk-key-hash:" + b64url(sha256(der));
  }

  /** Client data in the order sshd reads it: type, challenge, origin. */
  private static byte[] clientData(String type, String challenge, String origin, String pkg) {
    for (String part : new String[] {challenge, origin, pkg}) {
      if (!part.matches("[A-Za-z0-9._:/-]+")) throw new IllegalArgumentException("not plain text: " + part);
    }
    return ("{\"type\":\"" + type + "\",\"challenge\":\"" + challenge + "\",\"origin\":\"" + origin
        + "\",\"androidPackageName\":\"" + pkg + "\"}").getBytes(StandardCharsets.UTF_8);
  }

  private static byte[] authenticatorData(String rpId, int flags, byte[] attested) throws Exception {
    return ByteBuffer.allocate(37 + attested.length)
        .put(sha256(rpId.getBytes(StandardCharsets.UTF_8))).put((byte) flags).putInt(0).put(attested).array();
  }

  /** The new passkey's registrationResponseJson. {@code spki} is its P-256 public key. */
  static String created(String rpId, String challenge, String origin, String pkg, byte[] id, byte[] spki) throws Exception {
    if (spki.length != 91) throw new IllegalArgumentException("not a P-256 SPKI");
    ByteArrayOutputStream attested = new ByteArrayOutputStream();
    attested.write(new byte[16]); // AAGUID: none
    attested.write(new byte[] {0, (byte) id.length});
    attested.write(id);
    // The COSE key: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}
    attested.write(new byte[] {(byte) 0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20});
    attested.write(spki, 27, 32);
    attested.write(new byte[] {0x22, 0x58, 0x20});
    attested.write(spki, 59, 32);
    byte[] auth = authenticatorData(rpId, PRESENT | VERIFIED | ATTESTED, attested.toByteArray());
    // CBOR {"fmt": "none", "attStmt": {}, "authData": auth}
    ByteArrayOutputStream object = new ByteArrayOutputStream();
    object.write(0xa3);
    object.write(0x63); object.write("fmt".getBytes(StandardCharsets.UTF_8));
    object.write(0x64); object.write("none".getBytes(StandardCharsets.UTF_8));
    object.write(0x67); object.write("attStmt".getBytes(StandardCharsets.UTF_8)); object.write(0xa0);
    object.write(0x68); object.write("authData".getBytes(StandardCharsets.UTF_8));
    object.write(0x58); object.write(auth.length); object.write(auth);
    String name = b64url(id);
    return "{\"id\":\"" + name + "\",\"rawId\":\"" + name + "\",\"type\":\"public-key\",\"authenticatorAttachment\":\"platform\","
        + "\"clientExtensionResults\":{\"credProps\":{\"rk\":true}},\"response\":{"
        + "\"clientDataJSON\":\"" + b64url(clientData("webauthn.create", challenge, origin, pkg)) + "\","
        + "\"attestationObject\":\"" + b64url(object.toByteArray()) + "\","
        + "\"authenticatorData\":\"" + b64url(auth) + "\",\"transports\":[\"internal\"],"
        + "\"publicKey\":\"" + b64url(spki) + "\",\"publicKeyAlgorithm\":-7}}";
  }

  /** A sign-in's authenticationResponseJson. */
  static String signed(String rpId, String challenge, String origin, String pkg, byte[] id, String userId, PrivateKey key) throws Exception {
    byte[] client = clientData("webauthn.get", challenge, origin, pkg);
    byte[] auth = authenticatorData(rpId, PRESENT | VERIFIED, new byte[0]);
    Signature signature = Signature.getInstance("SHA256withECDSA");
    signature.initSign(key);
    signature.update(auth);
    signature.update(sha256(client));
    String name = b64url(id);
    return "{\"id\":\"" + name + "\",\"rawId\":\"" + name + "\",\"type\":\"public-key\",\"authenticatorAttachment\":\"platform\","
        + "\"clientExtensionResults\":{},\"response\":{"
        + "\"clientDataJSON\":\"" + b64url(client) + "\",\"authenticatorData\":\"" + b64url(auth) + "\","
        + "\"signature\":\"" + b64url(signature.sign()) + "\",\"userHandle\":\"" + userId + "\"}}";
  }

  public static void main(String[] args) throws Exception {
    KeyPairGenerator keys = KeyPairGenerator.getInstance("EC");
    keys.initialize(new ECGenParameterSpec("secp256r1"));
    KeyPair pair = keys.generateKeyPair();
    byte[] id = newId();
    System.out.println(created(args[0], args[3], args[1], args[2], id, pair.getPublic().getEncoded()));
    System.out.println(signed(args[0], args[4], args[1], args[2], id, "b3duZXI", pair.getPrivate()));
  }
}
