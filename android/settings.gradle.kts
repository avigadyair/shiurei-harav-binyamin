// מראה של Maven Central אצל Google קודם, כי Maven Central מגביל לפעמים בקשות (429)
val centralMirror = "https://maven-central.storage-download.googleapis.com/maven2/"
pluginManagement {
    repositories {
        google(); maven("https://maven-central.storage-download.googleapis.com/maven2/"); mavenCentral(); gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); maven(centralMirror); mavenCentral() }
}
rootProject.name = "ShiurimTurner"
include(":app")
