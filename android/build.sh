#!/bin/bash
# 갤럭시용 앱 만들기. 안드로이드 SDK 와 JDK 는 ~/android-dev, 서명 열쇠는 ~/android-dev/key 에 둔다.
# 열쇠를 잃으면 설치된 앱을 업데이트할 수 없다. 저장소에 올리지 않는다.
set -euo pipefail
cd "$(dirname "$0")"
DEV="$(cygpath -m ~/android-dev)"; JDK="$(ls -d "$DEV"/jdk/*/ | head -1)"; export JAVA_HOME="$JDK"
BT="$DEV/sdk/build-tools/35.0.1"; JAR="$DEV/sdk/platforms/android-35/android.jar"; KEY="$DEV/key"; OUT="$DEV/out"
VERSION="${1:?사용법: build.sh 버전번호(정수)}"
rm -rf "$OUT"; mkdir -p "$OUT/gen" "$OUT/cls" "$OUT/dex" "$KEY"
"$BT/aapt2" compile --dir res -o "$OUT/res.zip"
"$BT/aapt2" link -o "$OUT/a.apk" -I "$JAR" --manifest AndroidManifest.xml --java "$OUT/gen" --min-sdk-version 29 --target-sdk-version 34 \
  --version-code "$VERSION" --version-name "1.$VERSION" "$OUT/res.zip"
"$JDK/bin/javac" -encoding UTF-8 -Xlint:-options -source 11 -target 11 -classpath "$JAR" -d "$OUT/cls" "$OUT"/gen/oki/healthvideo/R.java src/oki/healthvideo/*.java
(cd "$OUT/cls" && "$JDK/bin/jar" cf ../cls.jar .)
"$JDK/bin/java" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 29 --lib "$JAR" --output "$OUT/dex" "$OUT/cls.jar"
(cd "$OUT/dex" && "$JDK/bin/jar" uf0 ../a.apk classes.dex)
"$BT/zipalign" -f 4 "$OUT/a.apk" "$OUT/b.apk"
if [ ! -f "$KEY/app.jks" ]; then
  (umask 077; head -c 24 /dev/urandom | base64 | tr -d '/+=' > "$KEY/password.txt")
  "$JDK/bin/keytool" -genkeypair -keystore "$KEY/app.jks" -storetype PKCS12 -alias app -keyalg RSA -keysize 2048 -validity 20000 \
    -dname "CN=Health_video" -storepass:file "$KEY/password.txt" -keypass:file "$KEY/password.txt"
fi
"$JDK/bin/java" -jar "$BT/lib/apksigner.jar" sign --ks "$KEY/app.jks" --ks-pass "file:$KEY/password.txt" --out "$OUT/Health_video.apk" "$OUT/b.apk"
"$JDK/bin/java" -jar "$BT/lib/apksigner.jar" verify --print-certs "$OUT/Health_video.apk" | head -2
ls -la "$OUT/Health_video.apk"
