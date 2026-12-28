import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// android/key.properties names the key that signs releases. It never goes into
// the repository; without it the build is signed with this computer's test key.
val signing =
    Properties().apply {
        val file = rootProject.file("key.properties")
        if (file.exists()) file.inputStream().use { load(it) }
    }

android {
    namespace = "dev.lockhaven.app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "dev.lockhaven.app"
        minSdk = 26
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (signing.containsKey("storeFile")) {
            create("release") {
                storeFile = rootProject.file(signing.getProperty("storeFile"))
                storePassword = signing.getProperty("storePassword")
                keyAlias = signing.getProperty("keyAlias")
                keyPassword = signing.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    sourceSets["main"].jniLibs.srcDir(layout.buildDirectory.dir("core").get().asFile)
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

// The connection core: tunnel, SSH and VNC, written in Go.
class Processor(val flutter: String, val folder: String, val go: String, val clang: String)

val processors =
    listOf(
        Processor("android-arm64", "arm64-v8a", "arm64", "aarch64-linux-android"),
        Processor("android-x64", "x86_64", "amd64", "x86_64-linux-android"),
    )
val wanted = (findProperty("target-platform") as String?)?.split(",") ?: processors.map { it.flutter }
val system = System.getProperty("os.name").lowercase()
val host =
    when {
        system.startsWith("windows") -> "windows-x86_64"
        system.startsWith("mac") -> "darwin-x86_64"
        else -> "linux-x86_64"
    }

val buildCore = tasks.register("buildCore")
for (processor in processors.filter { it.flutter in wanted }) {
    val library = layout.buildDirectory.file("core/${processor.folder}/liblockhaven_core.so")
    val task =
        tasks.register<Exec>("buildCore${processor.go.replaceFirstChar(Char::uppercase)}") {
            val ndk = androidComponents.sdkComponents.ndkDirectory.get().asFile
            val suffix = if (host.startsWith("windows")) ".cmd" else ""
            workingDir = rootProject.file("../core")
            environment("GOOS", "android")
            environment("GOARCH", processor.go)
            environment("CGO_ENABLED", "1")
            environment(
                "CC",
                "$ndk/toolchains/llvm/prebuilt/$host/bin/${processor.clang}26-clang$suffix",
            )
            // Go decides what is out of date, so this always runs.
            commandLine(
                "go", "build", "-trimpath", "-buildvcs=false", "-buildmode=c-shared",
                // Phones may use 16 KB pages.
                "-ldflags=-s -w -extldflags=-Wl,-z,max-page-size=16384,-soname,liblockhaven_core.so",
                "-o", library.get().asFile.path, ".",
            )
        }
    buildCore.configure { dependsOn(task) }
}
tasks.named("preBuild") { dependsOn(buildCore) }
