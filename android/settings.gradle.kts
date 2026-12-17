pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        // Kotlin のプラグインの目録は Portal にもあるが中身が別物で、そちらから取ると検証に落ちる。
        gradlePluginPortal {
            content { excludeGroupByRegex("org\\.jetbrains\\.kotlin.*") }
        }
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "echo"

include(":app")
include(":core:designsystem")
include(":core:haptics")
include(":core:analytics")
include(":core:model")
include(":core:wire")
