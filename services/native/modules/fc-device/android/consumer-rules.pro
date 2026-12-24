# Credential Manager loads its Play services provider by class name
# (androidx.credentials.playservices.CredentialProviderPlayServicesImpl), so
# R8 sees no reference to it and would strip it: then every passkey call in a
# release build answers "no provider dependencies found" (ov-1965). These are
# the rules androidx's own documentation gives.
-if class androidx.credentials.CredentialManager
-keep class androidx.credentials.playservices.** {
  *;
}

# FcDeviceModule's backLeaves finds this field by its name (ov-2091).
-keepclassmembers class com.facebook.react.ReactActivity {
  androidx.activity.OnBackPressedCallback mBackPressedCallback;
}
