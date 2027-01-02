import groovy.json.JsonSlurper
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
}

val webRoot = rootProject.projectDir.parentFile
val packageInfo = JsonSlurper().parse(webRoot.resolve("package.json")) as Map<*, *>
val apkVersionCode = providers.gradleProperty("androidVersionCode").orElse("1").get().toInt()
val distribution = providers.gradleProperty("androidDistribution").orElse("direct").get()
require(distribution in setOf("direct", "play")) { "androidDistribution must be direct or play." }
val signingFile = webRoot.resolve(".signing/android-release.json")
val localSigning = if (signingFile.isFile) JsonSlurper().parse(signingFile) as Map<*, *> else emptyMap<String, String>()
val signingStore = System.getenv("OPENIPTV_ANDROID_KEYSTORE")
    ?: webRoot.resolve(".signing/android-release.p12").takeIf { it.isFile }?.absolutePath
val signingPassword = System.getenv("OPENIPTV_ANDROID_STORE_PASSWORD") ?: localSigning["storePassword"] as? String
val signingAlias = System.getenv("OPENIPTV_ANDROID_KEY_ALIAS") ?: localSigning["keyAlias"] as? String ?: "openiptv"
val signingKeyPassword = System.getenv("OPENIPTV_ANDROID_KEY_PASSWORD") ?: localSigning["keyPassword"] as? String ?: signingPassword
val releaseSigningAvailable = !signingStore.isNullOrBlank() && !signingPassword.isNullOrBlank()
if (gradle.startParameter.taskNames.any { it.substringAfterLast(':') in setOf("assembleRelease", "bundleRelease") }) {
    require(releaseSigningAvailable) { "Configure a permanent Android signing key with npm run android:signing. See docs/android.md." }
}
val media3Version = "1.11.1"
val ffmpegDecoderVersion = "1.11.1+2"
val ffmpegSourceArchive by configurations.creating {
    isCanBeConsumed = false
    isTransitive = false
}
require(apkVersionCode in 1..2_100_000_000) { "androidVersionCode must be between 1 and 2100000000." }

android {
    namespace = "dev.openiptv.tv"
    compileSdk = 36

    defaultConfig {
        applicationId = if (distribution == "play") "googleplay.shayanline.openiptv" else "apk.shayanline.openiptv"
        minSdk = 24
        targetSdk = 36
        versionCode = apkVersionCode
        versionName = packageInfo["version"] as String
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        resValue("string", "app_name", if (distribution == "play") "OpenIPTV" else "OpenIPTV Direct")
        buildConfigField("String", "DISTRIBUTION", "\"$distribution\"")
    }

    if (releaseSigningAvailable) {
        signingConfigs {
            create("projectRelease") {
                storeFile = file(signingStore!!)
                storePassword = signingPassword
                keyAlias = signingAlias
                keyPassword = signingKeyPassword
            }
        }
        buildTypes {
            getByName("release") {
                signingConfig = signingConfigs.getByName("projectRelease")
            }
        }
    }
    buildFeatures {
        buildConfig = true
        resValues = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

val buildWeb by tasks.registering(Exec::class) {
    workingDir(webRoot)
    val npm = providers.gradleProperty("npmExecutable").getOrElse("npm")
    if (System.getProperty("os.name").startsWith("Windows")) {
        commandLine("cmd", "/c", npm, "run", "build")
    } else {
        commandLine(npm, "run", "build")
    }
    inputs.dir(webRoot.resolve("src"))
    inputs.dir(webRoot.resolve("public"))
    inputs.files(
        webRoot.resolve("index.html"),
        webRoot.resolve("package.json"),
        webRoot.resolve("package-lock.json"),
        webRoot.resolve("tsconfig.json"),
        webRoot.resolve("vite.config.ts"),
    )
    inputs.dir(webRoot.resolve("scripts"))
    outputs.dir(webRoot.resolve("dist"))
}

abstract class GeneratedFiles : Sync() {
    @get:OutputDirectory
    abstract val outputDirectory: DirectoryProperty
}

val syncWebAssets by tasks.registering(GeneratedFiles::class) {
    outputDirectory.set(layout.buildDirectory.dir("generated/webAssets"))
    dependsOn(buildWeb)
    from(webRoot.resolve("dist")) { into("web") }
    from(webRoot.resolve("LICENSE")) { into("web") }
    // WebView fits the existing TV layout to its density rather than fixing the zoom at 1.
    filesMatching("**/index.html") {
        filter { line -> line.replace(Regex("""width=1920,\s*initial-scale=1"""), "width=1920") }
    }
    into(outputDirectory)
}

val syncLauncherIcon by tasks.registering(GeneratedFiles::class) {
    outputDirectory.set(layout.buildDirectory.dir("generated/launcherResources"))
    from(webRoot.resolve("public/icon.png")) {
        into("drawable")
        rename { "app_icon.png" }
    }
    into(outputDirectory)
}

androidComponents.onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(syncWebAssets) { it.outputDirectory }
    variant.sources.res?.addGeneratedSourceDirectory(syncLauncherIcon) { it.outputDirectory }
}

val stageFfmpegSource by tasks.registering(Sync::class) {
    from(ffmpegSourceArchive)
    into(layout.buildDirectory.dir("outputs/ffmpeg-source"))
}

tasks.matching { it.name == "assembleRelease" || it.name == "bundleRelease" }.configureEach {
    dependsOn(stageFfmpegSource)
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("androidx.media3:media3-exoplayer:$media3Version")
    implementation("androidx.media3:media3-exoplayer-hls:$media3Version")
    implementation("androidx.media3:media3-exoplayer-dash:$media3Version")
    implementation("androidx.media3:media3-exoplayer-smoothstreaming:$media3Version")
    implementation("androidx.media3:media3-datasource-okhttp:$media3Version")
    implementation("androidx.media3:media3-ui:$media3Version")
    implementation("androidx.media3:media3-session:$media3Version")
    implementation("io.put:media3-ffmpeg-decoder:$ffmpegDecoderVersion")
    add(ffmpegSourceArchive.name, "io.put:media3-ffmpeg-decoder:$ffmpegDecoderVersion:ffmpeg-source@tar.xz")
}
