import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

const rootDir = process.cwd();
const androidDir = path.join(rootDir, "android");
const appDir = path.join(androidDir, "app");
const resDir = path.join(appDir, "src", "main", "res");
const iconSrc = path.join(
  rootDir,
  "public",
  "assets",
  "aistudio",
  "file_00000000bb7482109477775880dce89e_035027b1.png"
);

if (!fs.existsSync(appDir)) {
  console.error("Android project directory not found. Run 'npx cap add android' first.");
  process.exit(1);
}

const versionCode = Math.max(1, Number.parseInt(process.env.ANDROID_VERSION_CODE || "1", 10) || 1);
const versionName = process.env.ANDROID_VERSION_NAME || `1.0.${versionCode}`;

// 1. Update strings.xml with "Sound Factory"
const stringsPath = path.join(resDir, "values", "strings.xml");
if (fs.existsSync(stringsPath)) {
  let stringsXml = fs.readFileSync(stringsPath, "utf8");
  stringsXml = stringsXml
    .replace(/<string name="app_name">.*?<\/string>/, '<string name="app_name">Sound Factory</string>')
    .replace(/<string name="title_activity_main">.*?<\/string>/, '<string name="title_activity_main">Sound Factory</string>')
    .replace(/<string name="package_name">.*?<\/string>/, '<string name="package_name">com.soundfactory.studio</string>')
    .replace(/<string name="custom_url_scheme">.*?<\/string>/, '<string name="custom_url_scheme">com.soundfactory.studio</string>');
  fs.writeFileSync(stringsPath, stringsXml);
}

// 2. Ensure audio/network permissions, fullSensor rotation, and keyboard resize in AndroidManifest.xml
const manifestPath = path.join(appDir, "src", "main", "AndroidManifest.xml");
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, "utf8");
  if (!manifest.includes("android.permission.MODIFY_AUDIO_SETTINGS")) {
    manifest = manifest.replace(
      "<application",
      '    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />\n\n    <application'
    );
  }
  if (!manifest.includes("android:screenOrientation=")) {
    manifest = manifest.replace(
      'android:name=".MainActivity"',
      'android:name=".MainActivity"\n            android:screenOrientation="fullSensor"\n            android:windowSoftInputMode="adjustResize"'
    );
  }
  fs.writeFileSync(manifestPath, manifest);
}

// 2b. Enable fullscreen + display cutout shortEdges for Android 9+ (API 28+)
const valuesV28Dir = path.join(resDir, "values-v28");
fs.mkdirSync(valuesV28Dir, { recursive: true });
fs.writeFileSync(
  path.join(valuesV28Dir, "styles.xml"),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@null</item>
        <item name="android:windowFullscreen">true</item>
        <item name="android:windowLayoutInDisplayCutoutMode">shortEdges</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
        <item name="android:windowFullscreen">true</item>
        <item name="android:windowLayoutInDisplayCutoutMode">shortEdges</item>
    </style>
</resources>
`
);

// 2c. Enable immersive fullscreen in MainActivity (portrait + landscape)
function findMainActivity(dir) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findMainActivity(full);
      if (found) return found;
    } else if (entry.name === "MainActivity.java") {
      return full;
    }
  }
  return null;
}

const mainActivityPath = findMainActivity(path.join(appDir, "src", "main", "java"));
if (mainActivityPath) {
  const existing = fs.readFileSync(mainActivityPath, "utf8");
  const pkgMatch = existing.match(/package\s+([^;]+);/);
  const pkgName = pkgMatch ? pkgMatch[1] : "com.soundfactory.studio";
  fs.writeFileSync(
    mainActivityPath,
    `package ${pkgName};

import android.os.Bundle;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applyFullscreenMode();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyFullscreenMode();
        }
    }

    private void applyFullscreenMode() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.hide(WindowInsetsCompat.Type.systemBars());
            controller.setSystemBarsBehavior(
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            );
        }
    }
}
`
  );
}

// 3. Configure android/app/build.gradle: fixed applicationId, monotonic versionCode, and release signing
const gradlePath = path.join(appDir, "build.gradle");
if (fs.existsSync(gradlePath)) {
  let gradle = fs.readFileSync(gradlePath, "utf8");
  gradle = gradle.replace(/applicationId\s+"[^"]+"/, 'applicationId "com.soundfactory.studio"');
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);

  if (!gradle.includes("signingConfig signingConfigs.release")) {
    gradle = gradle.replace(
      /(buildTypes\s*\{\s*release\s*\{)/,
      `$1\n            if (System.getenv("ANDROID_KEYSTORE_PATH")) {\n                signingConfig signingConfigs.release\n            }`
    );
  }

  if (!/signingConfigs\s*\{/.test(gradle)) {
    const signingBlock = `    signingConfigs {
        release {
            def ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (ksPath != null && new File(ksPath).exists()) {
                storeFile file(ksPath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }
`;
    gradle = gradle.replace("    buildTypes {", `${signingBlock}\n    buildTypes {`);
  }
  fs.writeFileSync(gradlePath, gradle);
}

// 4. Generate Android mipmap launcher icons from the Sound Factory icon
if (fs.existsSync(iconSrc)) {
  const mipmapSizes = [
    { folder: "mipmap-mdpi", size: 48, fg: 108 },
    { folder: "mipmap-hdpi", size: 72, fg: 162 },
    { folder: "mipmap-xhdpi", size: 96, fg: 216 },
    { folder: "mipmap-xxhdpi", size: 144, fg: 324 },
    { folder: "mipmap-xxxhdpi", size: 192, fg: 432 },
  ];

  for (const { folder, size, fg } of mipmapSizes) {
    const outDir = path.join(resDir, folder);
    fs.mkdirSync(outDir, { recursive: true });
    execFileSync("convert", [iconSrc, "-resize", `${size}x${size}`, "-strip", path.join(outDir, "ic_launcher.png")]);
    execFileSync("convert", [iconSrc, "-resize", `${size}x${size}`, "-strip", path.join(outDir, "ic_launcher_round.png")]);
    const safeContent = Math.round(fg * 0.68);
    execFileSync("convert", [
      iconSrc,
      "-resize",
      `${safeContent}x${safeContent}`,
      "-gravity",
      "center",
      "-background",
      "#0D0F12",
      "-extent",
      `${fg}x${fg}`,
      "-strip",
      path.join(outDir, "ic_launcher_foreground.png"),
    ]);
  }

  const bgPath = path.join(resDir, "values", "ic_launcher_background.xml");
  fs.mkdirSync(path.dirname(bgPath), { recursive: true });
  fs.writeFileSync(
    bgPath,
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <color name="ic_launcher_background">#0D0F12</color>\n</resources>\n'
  );

  const drawableDir = path.join(resDir, "drawable");
  fs.mkdirSync(drawableDir, { recursive: true });
  execFileSync("convert", [
    iconSrc,
    "-resize",
    "420x420",
    "-gravity",
    "center",
    "-background",
    "#0D0F12",
    "-extent",
    "1080x1920",
    "-strip",
    path.join(drawableDir, "splash.png"),
  ]);
}

console.log(`Configured Sound Factory Android project (versionCode=${versionCode}, versionName=${versionName})`);
