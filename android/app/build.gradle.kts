import groovy.json.JsonSlurper
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
}

val webRoot = rootProject.projectDir.parentFile
val packageInfo = JsonSlurper().parse(webRoot.resolve("package.json")) as Map<*, *>
val apkVersionCode = providers.gradleProperty("androidVersionCode").orElse("1").get().toInt()
require(apkVersionCode in 1..2_100_000_000) { "androidVersionCode must be between 1 and 2100000000." }

android {
    namespace = "dev.openiptv.tv"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.openiptv.tv"
        minSdk = 23
        targetSdk = 36
        versionCode = apkVersionCode
        versionName = packageInfo["version"] as String
    }

    buildFeatures {
        buildConfig = true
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

dependencies {
    testImplementation("junit:junit:4.13.2")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("androidx.media3:media3-exoplayer:1.9.4")
    implementation("androidx.media3:media3-exoplayer-hls:1.9.4")
    implementation("androidx.media3:media3-exoplayer-dash:1.9.4")
    implementation("androidx.media3:media3-ui:1.9.4")
    implementation("androidx.media3:media3-session:1.9.4")
}
