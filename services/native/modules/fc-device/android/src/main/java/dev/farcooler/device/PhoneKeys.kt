package dev.farcooler.device

import android.content.Context
import android.util.Base64
import java.io.File
import java.security.SecureRandom
import java.security.cert.Certificate
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject

/// What shows a runner that a session key is in this phone's secure hardware, and which phone it is (ov-2167; the
/// runner's half is crates/daemon `attest/android.rs`). The Keystore certifies the key itself, with the challenge it was
/// made with inside, so the phone's id is there and nothing can put another in later.
internal object PhoneKeys {
  private val DOMAIN = "farcooler-phone-key-v1\u0000".toByteArray(Charsets.UTF_8)

  /// The challenge for a key of `account`'s: the domain, then the phone's 16 bytes.
  fun challenge(context: Context, account: String): ByteArray = DOMAIN + phoneId(context, account)

  /// The runner's `client.keep_session`, as fc-web's `keepSessionKey` reads it.
  fun proof(chain: Array<Certificate>): String = JSONObject()
    .put("platform", "android")
    .put("proof", JSONArray(chain.map { Base64.encodeToString(it.encoded, Base64.NO_WRAP) }))
    .toString()

  /// Which phone this is to `account`'s runners: the same each time and on each of them, and nothing alike for another
  /// account. Its secret is in no backup, so no other phone has it.
  @Synchronized
  private fun phoneId(context: Context, account: String): ByteArray {
    val file = File(context.noBackupFilesDir, "fc.phone")
    if (!file.exists() || file.length() != 32L) {
      val made = File(context.noBackupFilesDir, "fc.phone.new")
      made.writeBytes(ByteArray(32).also { SecureRandom().nextBytes(it) })
      check(made.renameTo(file)) { "The phone's id wasn't kept" }
    }
    val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(file.readBytes(), "HmacSHA256")) }
    return mac.doFinal(account.toByteArray(Charsets.UTF_8)).copyOf(16)
  }
}
