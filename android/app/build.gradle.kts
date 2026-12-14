plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// מספר גרסה עולה בכל בנייה ב-GitHub Actions
val vc = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()

// מפתח החתימה לא נשמר במאגר (הוא ציבורי). אם קיים קובץ מפתח בנתיב שב-SIGN_STORE, משתמשים בו;
// אחרת נבנה APK לא חתום, שנחתם אחר כך מחוץ למאגר.
val signStore = System.getenv("SIGN_STORE")?.let { file(it) }?.takeIf { it.exists() }

android {
    namespace = "com.avigad.shiurimbinyamin"
    compileSdk = 34
    defaultConfig {
        applicationId = "com.avigad.shiurimbinyamin"
        minSdk = 26
        targetSdk = 34
        versionCode = vc
        versionName = "1.0.$vc"
    }
    signingConfigs {
        if (signStore != null) create("rel") {
            storeFile = signStore
            storePassword = System.getenv("SIGN_STORE_PASSWORD")
            keyAlias = System.getenv("SIGN_KEY_ALIAS") ?: "shiurim"
            keyPassword = System.getenv("SIGN_KEY_PASSWORD") ?: System.getenv("SIGN_STORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            if (signStore != null) signingConfig = signingConfigs.getByName("rel")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    lint { checkReleaseBuilds = false; abortOnError = false }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.2")
    implementation("androidx.webkit:webkit:1.11.0")
}
