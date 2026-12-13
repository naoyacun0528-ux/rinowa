package blog.nextlab.echo.security

import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory

/** 版ごとに分けた実装。デバッグ用の抜け道はリリース版に入らない。 */
object AppAttestation {
    fun install() {
        FirebaseAppCheck.getInstance()
            .installAppCheckProviderFactory(
                PlayIntegrityAppCheckProviderFactory.getInstance(),
                true,
            )
        MediaAttestation.start()
    }
}
