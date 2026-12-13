package blog.nextlab.echo.ui.profile

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import blog.nextlab.echo.R
import blog.nextlab.echo.core.designsystem.RinowaTheme
import blog.nextlab.echo.core.designsystem.glassFace
import blog.nextlab.echo.core.haptics.HapticToken
import blog.nextlab.echo.core.haptics.LocalRinowaHaptics
import blog.nextlab.echo.core.model.UserId
import blog.nextlab.echo.data.ProfilePhotos
import blog.nextlab.echo.ui.auth.NoticeBanner
import blog.nextlab.echo.ui.auth.PrimaryButton
import blog.nextlab.echo.ui.auth.PrimaryButtonLabel
import blog.nextlab.echo.ui.auth.QuietButton
import blog.nextlab.echo.ui.auth.QuietButtonLabel
import blog.nextlab.echo.ui.auth.RinowaField
import blog.nextlab.echo.ui.common.Avatar
import blog.nextlab.echo.ui.common.ScreenHeader

/**
 * 自分のプロフィール。名前、一行、写真。
 *
 * 写真は Android のフォトピッカーから選ぶ。選んだ1枚だけが返ってきて、 **権限はまったく要らない** — Rinowa が写真ライブラリを読めるようになることは無い。
 * アイコンを設定するために保存領域へのアクセスを求めるのは、1つ借りるために 家全体の鍵を受け取るようなもの。
 */
@Composable
fun ProfileScreen(
    viewModel: ProfileViewModel,
    photos: ProfilePhotos?,
    me: UserId,
    onBack: () -> Unit,
) {
    val colors = RinowaTheme.colors
    val haptics = LocalRinowaHaptics.current
    val keyboard = LocalSoftwareKeyboardController.current

    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            if (uri != null) haptics.perform(HapticToken.SoftConfirm)
            viewModel.pickPhoto(uri)
        }

    // ViewModel は uid ごとに残るので、一度失敗するとそのまま居座る。開き直したときに
    // 読み直すのは、失敗しているときだけ。読めているものを取り直すと、書きかけが消える。
    LaunchedEffect(Unit) {
        if (!viewModel.loading && !viewModel.ready) viewModel.load()
    }

    // 選ぶことと保存することの間に切り取りが入る。重ねる小窓ではなく全画面にする。
    // 円をどこに置くか決めるには、写真全体が見えている必要がある。
    val cropping = viewModel.cropping
    if (cropping != null && photos != null) {
        PhotoCropScreen(
            source = cropping,
            photos = photos,
            onCancel = viewModel::cancelCrop,
            onCropped = viewModel::applyCrop,
        )
        return
    }

    Column(
        modifier =
            Modifier.fillMaxSize().background(colors.background).statusBarsPadding().imePadding()
    ) {
        ScreenHeader(
            title = stringResource(R.string.peer_profile_title),
            onBack = {
                keyboard?.hide()
                onBack()
            },
        )

        // 待っている・読めなかった・本当に空、の3つを別々に出す。同じ空欄で出すと、
        // まだ来ていない値を「無い」と読んだ人が、その空欄を保存してしまう。
        when {
            viewModel.loading -> ProfileLoading()

            !viewModel.ready ->
                ProfileUnavailable(
                    message = viewModel.error,
                    onRetry = viewModel::load,
                )

            else ->
                ProfileForm(
                    viewModel = viewModel,
                    photos = photos,
                    me = me,
                    onPickPhoto = {
                        haptics.perform(HapticToken.Selection)
                        picker.launch(
                            PickVisualMediaRequest(
                                ActivityResultContracts.PickVisualMedia.ImageOnly
                            )
                        )
                    },
                    onSaved = onBack,
                )
        }
    }
}

/** 読み込み中。空の欄を並べておくより、待っていると言うほうが正確。 */
@Composable
private fun ProfileLoading() {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text(
            stringResource(R.string.state_loading),
            style = type.listPreview,
            color = colors.textSecondary,
        )
    }
}

/**
 * 読めなかったときは編集欄を出さない。
 *
 * 出して押せなくするのでは足りない。空の欄は「一行も写真も無い自分」に見えるので、 名前だけ入れて保存され、サーバーにある一行と写真が消える。まだ何も持っていない、
 * とだけ言って、やり直す道を1つ置く。
 */
@Composable
private fun ProfileUnavailable(message: String?, onRetry: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = 24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        NoticeBanner(
            text = message ?: "プロフィールを読み込めませんでした。",
            isError = true,
        )
        Spacer(Modifier.height(14.dp))
        QuietButton(enabled = true, onClick = onRetry) { color ->
            QuietButtonLabel("もう一度読み込む", color)
        }
    }
}

/** 編集する中身。読み込めているときだけ出る。 */
@Composable
private fun ProfileForm(
    viewModel: ProfileViewModel,
    photos: ProfilePhotos?,
    me: UserId,
    onPickPhoto: () -> Unit,
    onSaved: () -> Unit,
) {
    val colors = RinowaTheme.colors
    val type = RinowaTheme.type
    val haptics = LocalRinowaHaptics.current
    val keyboard = LocalSoftwareKeyboardController.current

    Column(
        modifier =
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp)
    ) {
        Spacer(Modifier.height(8.dp))

        Box(
            Modifier.fillMaxWidth(),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                modifier = Modifier.size(112.dp).clip(CircleShape).clickable(onClick = onPickPhoto),
                contentAlignment = Alignment.Center,
            ) {
                val pending = viewModel.pendingPhoto
                // 置き場の revision を読むことで、描いたあとに届いた写真も出る。
                // ProfilePhotos.revision を参照。
                val stored = photos?.let {
                    it.revision
                    it.photo(me, viewModel.photoHash)
                }

                when {
                    pending != null ->
                        Image(
                            bitmap = pending.asImageBitmap(),
                            contentDescription = stringResource(R.string.profile_photo_selected),
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize().clip(CircleShape),
                        )

                    stored != null ->
                        Image(
                            bitmap = stored,
                            contentDescription = stringResource(R.string.profile_photo_current),
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize().clip(CircleShape),
                        )

                    else ->
                        Avatar(
                            title = viewModel.name.ifEmpty { "?" },
                            seed = me.value.hashCode(),
                            size = 112.dp,
                        )
                }
            }
        }

        Spacer(Modifier.height(10.dp))
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            Row {
                QuietButton(
                    enabled = !viewModel.saving,
                    onClick = onPickPhoto,
                ) { color ->
                    QuietButtonLabel("写真を選ぶ", color)
                }

                if (viewModel.photoHash != null || viewModel.pendingPhoto != null) {
                    QuietButton(
                        enabled = !viewModel.saving,
                        onClick = {
                            haptics.perform(HapticToken.SoftConfirm)
                            viewModel.removePhoto()
                        },
                    ) { _ ->
                        QuietButtonLabel("削除", colors.danger)
                    }
                }
            }
        }

        Spacer(Modifier.height(6.dp))
        Text(
            // 安心できる部分で、しかも本当のことなので、ここに書く。
            text = stringResource(R.string.profile_photo_note) + "元の写真と撮影場所などの情報は送られません。",
            style = type.labelSmall,
            color = colors.textTertiary,
        )

        Spacer(Modifier.height(24.dp))
        Text(
            stringResource(R.string.profile_name),
            style = type.label,
            color = colors.textSecondary,
        )
        Spacer(Modifier.height(8.dp))
        RinowaField(
            value = viewModel.name,
            onValueChange = viewModel::updateName,
            placeholder = stringResource(R.string.profile_display_name_label),
            enabled = !viewModel.saving,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(),
        )

        Spacer(Modifier.height(18.dp))
        Text(
            stringResource(R.string.profile_status),
            style = type.label,
            color = colors.textSecondary,
        )
        Spacer(Modifier.height(8.dp))
        Box(
            modifier =
                Modifier.fillMaxWidth()
                    .heightIn(min = 84.dp)
                    .glassFace(shape = RoundedCornerShape(16.dp), elevation = 2.dp)
                    .padding(horizontal = 16.dp, vertical = 14.dp)
        ) {
            if (viewModel.statusMessage.isEmpty()) {
                Text(
                    stringResource(R.string.profile_optional),
                    style = type.composer,
                    color = colors.textTertiary,
                )
            }
            BasicTextField(
                value = viewModel.statusMessage,
                onValueChange = viewModel::updateStatusMessage,
                enabled = !viewModel.saving,
                textStyle = type.composer.copy(color = colors.textPrimary),
                cursorBrush = SolidColor(colors.accent),
                modifier = Modifier.fillMaxWidth(),
            )
        }

        if (viewModel.error != null) Spacer(Modifier.height(14.dp))
        NoticeBanner(text = viewModel.error, isError = true)

        Spacer(Modifier.height(22.dp))
        PrimaryButton(
            enabled = !viewModel.saving && viewModel.name.isNotBlank() && viewModel.dirty,
            onClick = {
                keyboard?.hide()
                viewModel.save {
                    haptics.perform(HapticToken.Success)
                    onSaved()
                }
            },
        ) { color ->
            PrimaryButtonLabel(if (viewModel.saving) "保存しています" else "保存", color)
        }

        Spacer(Modifier.height(28.dp))
        Spacer(Modifier.navigationBarsPadding())
    }
}
