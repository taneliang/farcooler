package dev.farcooler.testprovider

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.CancellationSignal
import android.os.OutcomeReceiver
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.provider.BeginCreateCredentialRequest
import androidx.credentials.provider.BeginCreateCredentialResponse
import androidx.credentials.provider.BeginCreatePublicKeyCredentialRequest
import androidx.credentials.provider.BeginGetCredentialRequest
import androidx.credentials.provider.BeginGetCredentialResponse
import androidx.credentials.provider.BeginGetPublicKeyCredentialOption
import androidx.credentials.provider.CreateEntry
import androidx.credentials.provider.CredentialProviderService
import androidx.credentials.provider.ProviderClearCredentialStateRequest
import androidx.credentials.provider.PublicKeyCredentialEntry
import org.json.JSONObject

/// The test passkey provider (ov-2043), turned on by scripts/signin-walk.sh
/// --provider. It offers to make one passkey per site, and offers the one it
/// made. Credential Manager draws its own sheet for each; AnswerActivity
/// answers once that is accepted.
class ProviderService : CredentialProviderService() {
  override fun onBeginCreateCredentialRequest(request: BeginCreateCredentialRequest, cancellationSignal: CancellationSignal, callback: OutcomeReceiver<BeginCreateCredentialResponse, CreateCredentialException>) {
    if (request !is BeginCreatePublicKeyCredentialRequest) return callback.onError(CreateCredentialUnknownException("passkeys only"))
    callback.onResult(BeginCreateCredentialResponse(listOf(CreateEntry("owner", answer(AnswerActivity.CREATE)))))
  }

  override fun onBeginGetCredentialRequest(request: BeginGetCredentialRequest, cancellationSignal: CancellationSignal, callback: OutcomeReceiver<BeginGetCredentialResponse, GetCredentialException>) {
    val made = getSharedPreferences("passkeys", Context.MODE_PRIVATE)
    callback.onResult(BeginGetCredentialResponse(
      request.beginGetCredentialOptions.filterIsInstance<BeginGetPublicKeyCredentialOption>()
        .filter { made.contains(JSONObject(it.requestJson).getString("rpId")) }
        .map { PublicKeyCredentialEntry(this, "owner", answer(AnswerActivity.GET), it) },
    ))
  }

  override fun onClearCredentialStateRequest(request: ProviderClearCredentialStateRequest, cancellationSignal: CancellationSignal, callback: OutcomeReceiver<Void?, ClearCredentialException>) =
    callback.onResult(null)

  // Mutable: Credential Manager adds the whole request to it.
  private fun answer(action: String): PendingIntent = PendingIntent.getActivity(
    this, action.hashCode(), Intent(action).setClass(this, AnswerActivity::class.java),
    PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )
}
