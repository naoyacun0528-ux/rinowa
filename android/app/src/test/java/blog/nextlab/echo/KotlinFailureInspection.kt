package blog.nextlab.echo

import org.jetbrains.kotlin.cli.jvm.compiler.EnvironmentConfigFiles
import org.jetbrains.kotlin.cli.jvm.compiler.KotlinCoreEnvironment
import org.jetbrains.kotlin.com.intellij.lang.ASTNode
import org.jetbrains.kotlin.com.intellij.openapi.util.Disposer
import org.jetbrains.kotlin.com.intellij.psi.PsiElement
import org.jetbrains.kotlin.com.intellij.psi.TokenType
import org.jetbrains.kotlin.com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*

/** テスト専用。型解決や関数間の伝播を証明する解析器ではなく、危険な構文の再発防止。 */
@OptIn(org.jetbrains.kotlin.K1Deprecation::class, CompilerConfiguration.Internals::class)
internal class KotlinFailureInspection : AutoCloseable {
    private val disposable = Disposer.newDisposable()
    private val environment =
        KotlinCoreEnvironment.createForProduction(
            disposable,
            CompilerConfiguration(),
            EnvironmentConfigFiles.JVM_CONFIG_FILES,
        )
    private val factory = KtPsiFactory(environment.project, false)

    fun inspect(source: String, name: String = "Fixture.kt"): List<String> {
        val normalized = source.replace("\r\n", "\n").replace('\r', '\n')
        val file = factory.createFile(name, normalized)
        val failures = mutableListOf<String>()
        fun add(element: PsiElement, kind: String) {
            val line = normalized.take(element.textOffset).count { it == '\n' } + 1
            failures += "$name:$line $kind"
        }
        file.accept(
            object : KtTreeVisitorVoid() {
                override fun visitCallExpression(call: KtCallExpression) {
                    super.visitCallExpression(call)
                    when (call.callName()) {
                        "runCatching",
                        "cancellableResult" -> {
                            val (expression, calls) = chained(call)
                            val consumed = consumed(expression)
                            val handled = calls.any { handler ->
                                when (handler.callName()) {
                                    "onFailure",
                                    "getOrElse",
                                    "recover",
                                    "recoverCatching" -> meaningful(handler.lambdas().lastOrNull())
                                    "fold" ->
                                        meaningful(
                                            handler.valueArguments
                                                .firstOrNull {
                                                    it.getArgumentName()?.asName?.identifier ==
                                                        "onFailure"
                                                }
                                                ?.getArgumentExpression() as? KtLambdaExpression
                                                ?: handler.lambdas().getOrNull(1)
                                        )
                                    "exceptionOrNull",
                                    "isFailure",
                                    "isSuccess" ->
                                        consumed ||
                                            calls.any {
                                                it.callName() == "let" &&
                                                    meaningful(it.lambdas().lastOrNull())
                                            }
                                    else -> false
                                }
                            }
                            val discarded =
                                calls.any { it.callName() in setOf("getOrNull", "getOrDefault") } ||
                                    !consumed
                            if (discarded && !handled && !declared(expression))
                                add(call, "Resultの失敗を破棄")
                        }
                        "addSnapshotListener",
                        "snapshotFlow" -> {
                            call.lambdas().forEach { lambda ->
                                val error =
                                    lambda.valueParameters.getOrNull(1)?.name ?: return@forEach
                                val reported =
                                    PsiTreeUtil.findChildrenOfType(
                                            lambda,
                                            KtNameReferenceExpression::class.java,
                                        )
                                        .filter { it.getReferencedName() == error }
                                        .any { reference ->
                                            val argument =
                                                PsiTreeUtil.getParentOfType(
                                                    reference,
                                                    KtValueArgument::class.java,
                                                    true,
                                                )
                                            val target =
                                                argument?.parent?.parent as? KtCallExpression
                                            target != null &&
                                                target.callName() in
                                                    setOf(
                                                        "record",
                                                        "report",
                                                        "close",
                                                        "callback",
                                                        "onError",
                                                        "error",
                                                        "v",
                                                        "d",
                                                        "i",
                                                        "w",
                                                        "e",
                                                    )
                                        }
                                if (!reported && !declared(call)) add(call, "リスナーの失敗を破棄")
                            }
                        }
                    }
                }

                override fun visitCatchSection(section: KtCatchClause) {
                    super.visitCatchSection(section)
                    val statements = (section.catchBody as? KtBlockExpression)?.statements.orEmpty()
                    if (statements.all(::fallbackOnly) && !declared(section))
                        add(section, "catchで失敗を破棄")
                }
            }
        )
        return failures
    }

    private fun KtCallExpression.callName(): String? =
        (calleeExpression as? KtNameReferenceExpression)?.getReferencedName()

    private fun KtCallExpression.lambdas(): List<KtLambdaExpression> = valueArguments.mapNotNull {
        it.getArgumentExpression() as? KtLambdaExpression
    }

    private fun meaningful(lambda: KtLambdaExpression?): Boolean =
        lambda?.bodyExpression?.statements?.any { !fallbackOnly(it) } == true

    private fun fallbackOnly(expression: KtExpression): Boolean =
        when (expression) {
            is KtReturnExpression -> expression.returnedExpression?.let(::fallbackOnly) ?: true
            is KtConstantExpression -> expression.text in setOf("null", "false", "true", "0")
            is KtNameReferenceExpression -> expression.getReferencedName() == "Unit"
            is KtCallExpression ->
                expression.callName() in setOf("emptyList", "emptyMap", "emptySet")
            else -> false
        }

    private fun chained(call: KtCallExpression): Pair<KtExpression, List<KtCallExpression>> {
        var expression: KtExpression = call
        val initial = call.parent as? KtQualifiedExpression
        if (initial?.selectorExpression === call) expression = initial
        val calls = mutableListOf<KtCallExpression>()
        while (true) {
            val parent = expression.parent as? KtQualifiedExpression ?: break
            if (parent.receiverExpression !== expression) break
            (parent.selectorExpression as? KtCallExpression)?.let(calls::add)
            expression = parent
        }
        return expression to calls
    }

    private fun consumed(expression: KtExpression): Boolean {
        val parent = expression.parent
        return when (parent) {
            is KtProperty,
            is KtReturnExpression,
            is KtValueArgument,
            is KtBinaryExpression -> true
            is KtParenthesizedExpression,
            is KtLabeledExpression -> consumed(parent as KtExpression)
            is KtBlockExpression -> {
                if (parent.statements.lastOrNull() !== expression) false
                else {
                    val function = parent.parent
                    if (function is KtFunctionLiteral) {
                        val lambda = function.parent as? KtLambdaExpression
                        val call =
                            PsiTreeUtil.getParentOfType(lambda, KtCallExpression::class.java, true)
                        call?.callName() !in
                            setOf(
                                "launch",
                                "forEach",
                                "forEachIndexed",
                                "collect",
                                "onSuccess",
                                "onFailure",
                                "addOnSuccessListener",
                                "addOnFailureListener",
                            )
                    } else false
                }
            }
            else -> true // 分岐や返り値への伝播は呼び出し元に判断を渡している。
        }
    }

    private fun declared(element: PsiElement): Boolean {
        fun comment(node: ASTNode) =
            node.elementType in
                setOf(KtTokens.EOL_COMMENT, KtTokens.BLOCK_COMMENT, KtTokens.DOC_COMMENT)
        fun reason(node: ASTNode) =
            comment(node) && Regex("swallow-ok:\\s*\\S").containsMatchIn(node.text)
        fun containsReason(node: ASTNode): Boolean {
            if (reason(node)) return true
            var child = node.firstChildNode
            while (child != null) {
                if (containsReason(child)) return true
                child = child.treeNext
            }
            return false
        }
        if (containsReason(element.node)) return true
        var subject: PsiElement? = element
        repeat(10) {
            if (subject is KtNamedFunction) {
                // 宣言のKDoc・修飾子付近のコメントは、その関数の理由として扱う。
                val function = subject as KtNamedFunction
                val bodyStart = function.bodyExpression?.textOffset ?: Int.MAX_VALUE
                fun prefixReason(node: ASTNode): Boolean {
                    if (node.startOffset >= bodyStart) return false
                    if (reason(node)) return true
                    var child = node.firstChildNode
                    while (child != null) {
                        if (prefixReason(child)) return true
                        child = child.treeNext
                    }
                    return false
                }
                if (prefixReason(function.node)) return true
            }
            var previous = subject?.node?.treePrev
            while (
                previous != null &&
                    (previous.elementType == TokenType.WHITE_SPACE ||
                        comment(previous) ||
                        previous.elementType == KtTokens.ELSE_KEYWORD)
            ) {
                if (reason(previous)) return true
                previous = previous.treePrev
            }
            // 関数を越えて別の宣言の理由を流用しない。
            if (subject is KtNamedFunction) return false
            subject = subject?.parent
        }
        return false
    }

    override fun close() {
        Disposer.dispose(disposable)
    }
}
