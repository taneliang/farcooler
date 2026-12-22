package dev.farcooler.testprovider

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialUnknownException
import androidx.credentials.provider.CallingAppInfo
import androidx.credentials.provider.PendingIntentHandler
import org.json.JSONObject
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.spec.ECGenParameterSpec

/// Answers the sheet the person accepted, and draws nothing: the passkey is
/// made or signed with at once (Authenticator.java says what that leaves out).
class AnswerActivity : Activity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val answer = Intent()
    try {
      if (intent.action == CREATE) create(answer) else get(answer)
    } catch (e: Exception) {
      Log.e("TestPasskeys", "${intent.action} failed", e)
      if (intent.action == CREATE) PendingIntentHandler.setCreateCredentialException(answer, CreateCredentialUnknownException(e.toString()))
      else PendingIntentHandler.setGetCredentialException(answer, GetCredentialUnknownException(e.toString()))
    }
    setResult(RESULT_OK, answer)
    finish()
  }

  private fun create(answer: Intent) {
    val request = PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent)!!
    val asked = JSONObject((request.callingRequest as CreatePublicKeyCredentialRequest).requestJson)
    val rpId = asked.getJSONObject("rp").getString("id")
    val pair = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE).apply {
      initialize(KeyGenParameterSpec.Builder(rpId, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).build())
    }.generateKeyPair()
    val id = Authenticator.newId()
    val made = JSONObject().put("id", Authenticator.b64url(id)).put("user", asked.getJSONObject("user").getString("id"))
    getSharedPreferences("passkeys", Context.MODE_PRIVATE).edit().putString(rpId, made.toString()).commit()
    PendingIntentHandler.setCreateCredentialResponse(answer, CreatePublicKeyCredentialResponse(
      Authenticator.created(rpId, asked.getString("challenge"), originOf(request.callingAppInfo), request.callingAppInfo.packageName, id, pair.public.encoded)))
    Log.i("TestPasskeys", "made a passkey for $rpId")
  }

  private fun get(answer: Intent) {
    val request = PendingIntentHandler.retrieveProviderGetCredentialRequest(intent)!!
    val asked = JSONObject(request.credentialOptions.filterIsInstance<GetPublicKeyCredentialOption>().first().requestJson)
    val rpId = asked.getString("rpId")
    val made = JSONObject(getSharedPreferences("passkeys", Context.MODE_PRIVATE).getString(rpId, null)!!)
    val key = KeyStore.getInstance(KEYSTORE).apply { load(null) }.getKey(rpId, null) as PrivateKey
    PendingIntentHandler.setGetCredentialResponse(answer, GetCredentialResponse(PublicKeyCredential(
      Authenticator.signed(rpId, asked.getString("challenge"), originOf(request.callingAppInfo), request.callingAppInfo.packageName,
        Base64.decode(made.getString("id"), Base64.URL_SAFE), made.getString("user"), key))))
    Log.i("TestPasskeys", "signed in with the passkey for $rpId")
  }

  private fun originOf(app: CallingAppInfo): String = Authenticator.originOf(app.signingInfo.apkContentsSigners.first().toByteArray())

  companion object {
    const val CREATE = "dev.farcooler.testprovider.CREATE"
    const val GET = "dev.farcooler.testprovider.GET"
    private const val KEYSTORE = "AndroidKeyStore"
  }
}
