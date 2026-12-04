const fs = require("fs");
const path = require("path");

const file = path.join(
  __dirname,
  "..",
  "node_modules",
  "react-native-bluetooth-classic",
  "android",
  "build.gradle"
);

if (!fs.existsSync(file)) {
  console.log("Bluetooth Classic Gradle file not found; skipping patch.");
  process.exit(0);
}

let gradle = fs.readFileSync(file, "utf8");

if (!gradle.includes("buildConfig true")) {
  gradle = gradle.replace(
    /android\s*\{/,
    "android {\n    buildFeatures {\n        buildConfig true\n    }"
  );
  fs.writeFileSync(file, gradle);
}

console.log("Applied Bluetooth Classic BuildConfig fix.");
