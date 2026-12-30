import java.util.Properties
import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}
// Generate native strings from the same translations as the desktop pairing panel.
val wirelessStrings = layout.buildDirectory.dir("generated/res/wireless")
val generateWirelessStrings by tasks.registering {
    val locales = rootProject.file("../../../../resources/i18n")
    inputs.files(fileTree(locales) { include("*/main.json") })
    outputs.dir(wirelessStrings)
    doLast {
        locales.listFiles()!!.filter { it.isDirectory }.forEach { dir ->
            val locale = JsonSlurper().parse(dir.resolve("main.json"), "UTF-8") as Map<*, *>
            val common = locale["common"] as Map<*, *>
            val library = locale["mobileLibrary"] as Map<*, *>
            val strings = (locale["wireless"] as Map<*, *>).entries.associate { it.key.toString() to it.value } +
                mapOf("copy" to common["copy"], "cancel" to common["cancel"],
                    "clean" to library["clean"], "clean_help" to library["help"],
                    "clean_cache" to library["cache"], "clean_confirm" to common["confirm"],
                    "waiting" to (locale["treeSync"] as Map<*, *>)["waiting"])
            val suffix = when(dir.name) {
                "en-US" -> ""
                "pt-BR", "zh-CN", "zh-TW" -> "-" + dir.name.replace("-", "-r")
                else -> "-" + dir.name.substringBefore("-")
            }
            val xml = wirelessStrings.get().file("values$suffix/wireless.xml").asFile
            xml.parentFile.mkdirs()
            xml.writeText(strings.entries.joinToString("\n", "<resources>\n", "\n</resources>") {
                val safe = it.value.toString().replace("&","&amp;").replace("<","&lt;").replace("'","\\'")
                """<string name="wire_${it.key}">$safe</string>"""
            })
        }
    }
}
tasks.named("preBuild").configure { dependsOn(generateWirelessStrings) }

android {
    sourceSets["main"].res.srcDir(wirelessStrings)
    compileSdk = 36
    packaging {
        jniLibs.useLegacyPackaging = true
        jniLibs.keepDebugSymbols.add("*/arm64-v8a/librfilelan.so")
    }
    namespace = "com.rclone.manager"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.rclone.manager"
        manifestPlaceholders["wirelessTitle"] = if(project.hasProperty("rfileWirelessTest")) "R-file Test" else "@string/main_activity_title"
        minSdk = 24
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            isMinifyEnabled = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    buildFeatures {
        buildConfig = true
    }
}

// The Tauri CLI rewrites the debug applicationIdSuffix on every build.
if (project.hasProperty("rfileWirelessTest")) {
    androidComponents.onVariants(androidComponents.selector().withBuildType("debug")) {
        it.applicationId.set("com.rclone.manager.wireless")
    }
}

rust {
    rootDirRel = "../../../"
}

// Resolve the Kotlin verifier from the same crate version selected by Cargo.
val rustlsAndroidPackage = providers.exec {
    workingDir(rootProject.projectDir)
    commandLine("cargo", "metadata", "--locked", "--format-version", "1",
        "--filter-platform", "aarch64-linux-android", "--manifest-path",
        rootProject.file("../../../Cargo.toml").absolutePath)
}.standardOutput.asText.map { output ->
    val metadata = JsonSlurper().parseText(output) as Map<*, *>
    (metadata["packages"] as List<*>).map { it as Map<*, *> }
        .first { it["name"] == "rustls-platform-verifier-android" }
}

repositories {
    maven {
        url = uri("https://github.com/rustls/rustls-platform-verifier/raw/maven-archive/android-release-support/maven/")
        metadataSources { mavenPom(); artifact() }
    }
}

dependencies {
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("org.rustls:rustls-platform-verifier:${rustlsAndroidPackage.get()["version"]}")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")
