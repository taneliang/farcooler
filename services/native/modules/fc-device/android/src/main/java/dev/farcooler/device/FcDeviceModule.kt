package dev.farcooler.device

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.HapticFeedbackConstants
import androidx.activity.OnBackPressedCallback
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.GetCredentialException
import com.facebook.react.ReactActivity
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec

/// The test build's package (test-build.js), the only one that may use a software key.
private const val TEST_BUILD = "dev.farcooler.spike.test"
private val HARDWARE = setOf("strongbox", "tee", "hardware")

/// The device module (ov-1945, ov-1965): a session key that never leaves the
/// Android Keystore, and passkeys through Credential Manager. R8 keeps
/// Credential Manager's Play services provider by this library's own
/// consumer rules (consumer-rules.pro).
///
/// The session key's rules (ov-2026, N-6), as the iPhone's:
/// - It signs only while the phone is unlocked (Android 9 and up).
/// - A phone with no secure hardware for it gets no session key: the passkey
///   signs in each time. Only a test build may use a software key, as an
///   emulator has no other.
/// - `signBytes` is the one way to ask it for a signature.
class FcDeviceModule : Module() {
  private var network: NetworkReturn? = null

  override fun definition() = ModuleDefinition {
    Name("FcDevice")

    Events("onNetwork")
    OnCreate {
      network = appContext.reactContext?.let { context -> NetworkReturn(context) { sendEvent("onNetwork", emptyMap<String, Any?>()) } }
      network?.start()
    }
    OnDestroy { network?.stop() }

    // What a DOM component's web view sits in (ov-2046).
    View(PageFrame::class) {}

    /// The chat over the work, and what a finger takes it by (ChatSlide.kt, ov-2271).
    View(ChatSlide::class) {
      Events("onSlide")
      Prop("up") { view: ChatSlide, up: Boolean -> view.up = up }
      Prop("still") { view: ChatSlide, still: Boolean -> view.still = still }
      Prop("counts") { view: ChatSlide, counts: Boolean -> view.counts = counts }
      OnViewDidUpdateProps { view: ChatSlide -> view.settle() }
    }
    View(ChatGrip::class) {
      Prop("up") { view: ChatGrip, up: Boolean -> view.up = up }
      Prop("on") { view: ChatGrip, on: Boolean -> view.on = on }
    }
    Constant("slides") { true }

    /// The room round a message box's words, and the pictures pasted into them (WordsRoom.kt, ov-2385).
    View(WordsRoom::class) {
      Events("onFiles")
    }
    Constant("rooms") { true }

    /// `account`: whose key it will be, for the phone's id its certificate is made with (PhoneKeys.kt).
    Function("sessionKey") { alias: String, account: String? ->
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val made = !store.containsAlias(alias)
      if (made) {
        try {
          generate(alias, account, strongBox = true)
        } catch (e: Exception) {
          // No StrongBox on this device (StrongBoxUnavailableException, API 28+): the TEE, or software.
          generate(alias, account, strongBox = false)
        }
      }
      val entry = store.getEntry(alias, null) as KeyStore.PrivateKeyEntry
      val level = levelOf(entry.privateKey)
      val hardware = level in HARDWARE
      if (!hardware && appContext.reactContext?.packageName != TEST_BUILD) {
        store.deleteEntry(alias)
        throw CodedException("ERR_NO_SECURE_KEY", "This phone has no secure hardware for a session key ($level), so it keeps none", null)
      }
      val chain = store.getCertificateChain(alias) ?: emptyArray()
      mapOf(
        "publicKey" to Base64.encodeToString(entry.certificate.publicKey.encoded, Base64.NO_WRAP),
        "securityLevel" to level,
        "hardware" to hardware,
        "chain" to chain.size,
        "root" to ((chain.lastOrNull() as? X509Certificate)?.subjectX500Principal?.name ?: ""),
        "made" to made,
      )
    }

    /// What shows a runner that the key named `alias` is in this phone's secure hardware (ov-2167): the certificates the
    /// Keystore made with it. `account` is in them already, from when the key was made.
    AsyncFunction("provePhoneKey") { alias: String, account: String ->
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val chain = store.getCertificateChain(alias) ?: throw CodedException("ERR_NO_KEY", "No session key named $alias", null)
      PhoneKeys.proof(chain)
    }

    /// The session key's signature over raw bytes (base64 in, base64 DER
    /// out): what an SSH login asks it to sign (ov-1965).
    Function("signBytes") { alias: String, data: String ->
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val entry = store.getEntry(alias, null) as? KeyStore.PrivateKeyEntry
        ?: throw CodedException("ERR_NO_KEY", "No session key named $alias", null)
      val signature = Signature.getInstance("SHA256withECDSA").apply {
        initSign(entry.privateKey)
        update(Base64.decode(data, Base64.NO_WRAP))
      }.sign()
      Base64.encodeToString(signature, Base64.NO_WRAP)
    }

    /// Back is the system's while it would leave the app, so Android shows what is behind it under the finger (ov-2091).
    /// React Native's activity has a callback for Back that is always on, which hides from the system that nothing here
    /// wants it. The callback is private and there is no other way to it: with none found, Back works as before,
    /// without the preview. consumer-rules.pro keeps the field's name.
    Function("backLeaves") { leaves: Boolean ->
      val activity = appContext.currentActivity as? ReactActivity
      activity?.runOnUiThread {
        runCatching {
          val field = ReactActivity::class.java.getDeclaredField("mBackPressedCallback").apply { isAccessible = true }
          (field.get(activity) as OnBackPressedCallback).isEnabled = !leaves
        }
      }
    }

    /// An answer pressed, and one refused (ov-2095). By the view, so Android plays them only while the person has touch
    /// feedback on, and the app needs no permission to vibrate. Before Android 11 there are no such two.
    Function("feel") { what: String ->
      val activity = appContext.currentActivity
      activity?.runOnUiThread {
        val named = Build.VERSION.SDK_INT >= 30
        activity.window.decorView.performHapticFeedback(
          if (what == "refused") { if (named) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS }
          else if (named) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
        )
      }
    }

    /// Deletes the session key: the runner refused it, or the person signed out.
    Function("forgetSessionKey") { alias: String ->
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val had = store.containsAlias(alias)
      if (had) store.deleteEntry(alias)
      had
    }

    AsyncFunction("passkeyCreate") Coroutine { requestJson: String ->
      val activity = appContext.currentActivity ?: throw CodedException("ERR_NO_ACTIVITY", "No activity to show the passkey sheet over", null)
      try {
        val response = CredentialManager.create(activity).createCredential(activity, CreatePublicKeyCredentialRequest(requestJson))
        (response as CreatePublicKeyCredentialResponse).registrationResponseJson
      } catch (e: CreateCredentialException) {
        // The type's string, not the class's name: R8 renames the class in a release build (ov-2043).
        throw CodedException("ERR_PASSKEY", "${e.type}: ${e.message}", e)
      } catch (e: Exception) {
        throw CodedException("ERR_PASSKEY", "${e.javaClass.simpleName}: ${e.message}", e)
      }
    }

    AsyncFunction("passkeyGet") Coroutine { requestJson: String ->
      val activity = appContext.currentActivity ?: throw CodedException("ERR_NO_ACTIVITY", "No activity to show the passkey sheet over", null)
      try {
        val result = CredentialManager.create(activity)
          .getCredential(activity, GetCredentialRequest(listOf(GetPublicKeyCredentialOption(requestJson))))
        (result.credential as PublicKeyCredential).authenticationResponseJson
      } catch (e: GetCredentialException) {
        throw CodedException("ERR_PASSKEY", "${e.type}: ${e.message}", e)
      } catch (e: Exception) {
        throw CodedException("ERR_PASSKEY", "${e.javaClass.simpleName}: ${e.message}", e)
      }
    }
  }

  /// Where the key store says `key` lives.
  private fun levelOf(key: PrivateKey): String {
    val info = KeyFactory.getInstance(key.algorithm, "AndroidKeyStore").getKeySpec(key, KeyInfo::class.java)
    if (Build.VERSION.SDK_INT < 31) {
      @Suppress("DEPRECATION")
      return if (info.isInsideSecureHardware) "hardware" else "software"
    }
    return when (info.securityLevel) {
      KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
      KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "tee"
      // At least the TEE; Android won't say which.
      KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE -> "hardware"
      KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
      else -> "unknown (${info.securityLevel})"
    }
  }

  private fun generate(alias: String, account: String?, strongBox: Boolean) {
    val context = appContext.reactContext
    val challenge = if (account != null && context != null) PhoneKeys.challenge(context, account) else alias.toByteArray(Charsets.UTF_8)
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      // Asks for a key attestation chain, which says where the key was made, and with an account which phone's it is.
      .setAttestationChallenge(challenge)
      .apply {
        if (Build.VERSION.SDK_INT >= 28) {
          setIsStrongBoxBacked(strongBox)
          // A locked phone's key makes no signature: `signBytes` throws, and the app waits (src/runner/remote.ts).
          setUnlockedDeviceRequired(true)
        }
      }
      .build()
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply { initialize(spec) }.generateKeyPair()
  }
}
