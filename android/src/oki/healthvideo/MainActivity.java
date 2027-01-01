package oki.healthvideo;

import android.accounts.Account;
import android.accounts.AccountManager;
import android.accounts.AccountManagerCallback;
import android.accounts.OperationCanceledException;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentUris;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.database.Cursor;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** 웹앱을 그대로 보여 주고, 웹이 할 수 없는 일(삼성 갤러리 열기, 원래 날짜 읽기, 구글 계정 연결)만 맡는다. */
public class MainActivity extends Activity {
  static final String HOME = "https://unifor01-oki.github.io/Health_video/";
  static final String SHARED = "https://shared.health-video.invalid/";
  static final String GALLERY = "com.sec.android.gallery3d";
  static final int PICK = 1, ACCOUNT = 2;
  static final String GOOGLE = "com.google";
  static final String DRIVE = "oauth2:https://www.googleapis.com/auth/drive.file"; // 이 앱이 만든 파일만

  private FrameLayout root;
  private WebView web;
  private ValueCallback<Uri[]> waiting;
  private View full;
  private WebChromeClient.CustomViewCallback fullDone;
  private volatile String picked = "[]";
  private final List<Uri> shared = new ArrayList<>();

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    root = new FrameLayout(this);
    web = new WebView(this);
    web.setBackgroundColor(getColor(R.color.paper));
    root.addView(web, new FrameLayout.LayoutParams(-1, -1));
    setContentView(root);

    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setTextZoom(100);
    web.addJavascriptInterface(new Bridge(), "HealthApp");
    web.setWebViewClient(new Pages());
    web.setWebChromeClient(new Chrome());

    takeShared(getIntent());
    web.loadUrl(startUrl(getIntent()));
  }

  private static boolean ours(Uri u) { return u != null && u.toString().startsWith(HOME); }

  private String startUrl(Intent i) {
    String box = i.getStringExtra("url");
    return box != null && ours(Uri.parse(box)) ? box : HOME;
  }

  @Override protected void onNewIntent(Intent i) {
    super.onNewIntent(i);
    setIntent(i);
    if (i.getStringExtra("url") != null) web.loadUrl(startUrl(i));
    else if (takeShared(i)) web.evaluateJavascript("dispatchEvent(new Event('healthapp-shared'))", null);
  }

  /* ---------- 갤러리의 "공유"로 받은 영상 ---------- */

  private boolean takeShared(Intent i) {
    String action = i.getAction();
    // 최근 앱 목록에서 다시 열 때 같은 영상을 또 받지 않는다
    if ((i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
    List<Uri> list = new ArrayList<>();
    if (Intent.ACTION_SEND.equals(action)) {
      Uri u = i.getParcelableExtra(Intent.EXTRA_STREAM);
      if (u != null) list.add(u);
    } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
      List<Uri> many = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
      if (many != null) for (Uri u : many) if (u != null) list.add(u);
    }
    list.removeIf(u -> !"content".equals(u.getScheme()));
    if (list.isEmpty()) return false;
    synchronized (shared) { shared.clear(); shared.addAll(list); }
    return true;
  }

  /* ---------- 영상 고르기 ---------- */

  private void choose(boolean camera, boolean gallery, boolean many) {
    picked = "[]";
    List<Intent> tries = new ArrayList<>();
    if (camera) tries.add(new Intent(MediaStore.ACTION_VIDEO_CAPTURE));
    else {
      if (gallery) {
        // 삼성 갤러리를 이름으로 지정해 "작업 선택" 없이 바로 연다
        tries.add(new Intent(Intent.ACTION_GET_CONTENT).setType("video/*").setPackage(GALLERY));
        tries.add(new Intent(Intent.ACTION_PICK).setType("video/*").setPackage(GALLERY));
        tries.add(new Intent(Intent.ACTION_PICK, MediaStore.Video.Media.EXTERNAL_CONTENT_URI));
      }
      tries.add(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("video/*"));
      for (Intent t : tries) t.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }
    for (Intent t : tries) {
      try { startActivityForResult(t, PICK); return; }
      catch (ActivityNotFoundException | SecurityException e) { /* 다음 방법으로 */ }
    }
    answer(null);
    Toast.makeText(this, "영상을 고를 앱을 찾지 못했습니다", Toast.LENGTH_LONG).show();
  }

  private void answer(Uri[] uris) {
    ValueCallback<Uri[]> w = waiting;
    waiting = null;
    if (w != null) w.onReceiveValue(uris);
  }

  @Override protected void onActivityResult(int request, int result, Intent data) {
    super.onActivityResult(request, result, data);
    if (request == ACCOUNT) {
      String name = result == RESULT_OK && data != null ? data.getStringExtra(AccountManager.KEY_ACCOUNT_NAME) : null;
      if (name == null) { tell(null, "cancel"); return; }
      prefs().edit().putString("account", name).apply();
      askToken(name, true);
      return;
    }
    if (request != PICK) return;
    List<Uri> uris = new ArrayList<>();
    if (result == RESULT_OK && data != null) {
      ClipData clip = data.getClipData();
      if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) add(uris, clip.getItemAt(i).getUri());
      else add(uris, data.getData());
    }
    if (uris.isEmpty()) { answer(null); return; }
    new Thread(() -> {
      picked = describe(uris).toString();
      runOnUiThread(() -> answer(uris.toArray(new Uri[0])));
    }).start();
  }

  private static void add(List<Uri> list, Uri u) { if (u != null && !list.contains(u)) list.add(u); }

  /* ---------- 갤러리에 적힌 이름과 날짜 ---------- */

  private JSONArray describe(List<Uri> uris) {
    JSONArray out = new JSONArray();
    for (Uri u : uris) {
      Map<String, String> row = row(u);
      // 선택 화면이 날짜를 빼고 주면 같은 영상을 미디어 목록에서 다시 찾는다
      if (when(row) == 0) {
        try {
          long id = Long.parseLong(u.getLastPathSegment().replaceAll("^.*:", ""));
          for (Map.Entry<String, String> e : row(ContentUris.withAppendedId(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, id)).entrySet()) row.putIfAbsent(e.getKey(), e.getValue());
        } catch (RuntimeException e) { /* 번호가 없는 주소 */ }
      }
      try {
        String type = getContentResolver().getType(u);
        out.put(new JSONObject().put("name", row.getOrDefault("_display_name", "video.mp4"))
            .put("type", type == null ? "video/mp4" : type).put("date", when(row)));
      } catch (org.json.JSONException e) { throw new IllegalStateException(e); }
    }
    return out;
  }

  private Map<String, String> row(Uri u) {
    Map<String, String> row = new HashMap<>();
    try (Cursor c = getContentResolver().query(u, null, null, null, null)) {
      if (c != null && c.moveToFirst()) {
        for (int i = 0; i < c.getColumnCount(); i++) {
          if (c.getType(i) == Cursor.FIELD_TYPE_STRING || c.getType(i) == Cursor.FIELD_TYPE_INTEGER) row.put(c.getColumnName(i), c.getString(i));
        }
      }
    } catch (RuntimeException e) { /* 읽을 수 없으면 날짜 없이 넘긴다 */ }
    return row;
  }

  // 갤러리와 같은 순서: 찍은 날짜, 저장된 날짜(초 단위 기록은 1000배)
  private static long when(Map<String, String> row) {
    String[] keys = {"datetaken", "last_modified", "date_modified", "date_added"};
    for (String k : keys) {
      try {
        long v = Long.parseLong(row.getOrDefault(k, "0"));
        if (v > 0) return v < 100000000000L ? v * 1000 : v;
      } catch (NumberFormatException e) { /* 다음 칸 */ }
    }
    return 0;
  }

  /* ---------- 구글 드라이브 연결: 휴대폰에 등록된 계정으로 1시간짜리 권한을 받는다 ---------- */

  private SharedPreferences prefs() { return getSharedPreferences("drive", MODE_PRIVATE); }

  private void askToken(String name, boolean interactive) {
    Account account = new Account(name, GOOGLE);
    AccountManagerCallback<Bundle> done = f -> {
      try {
        String token = f.getResult().getString(AccountManager.KEY_AUTHTOKEN);
        tell(token, token == null ? "consent" : null);
      } catch (OperationCanceledException e) {
        tell(null, "cancel");
      } catch (java.io.IOException e) {
        tell(null, "network");
      } catch (Exception e) {
        tell(null, String.valueOf(e.getMessage()));
      }
    };
    AccountManager m = AccountManager.get(this);
    try {
      if (interactive) m.getAuthToken(account, DRIVE, null, this, done, null);
      else m.getAuthToken(account, DRIVE, null, false, done, null);
    } catch (RuntimeException e) { tell(null, String.valueOf(e.getMessage())); }
  }

  private void tell(String token, String error) {
    try {
      String detail = new JSONObject().put("token", token).put("error", error).toString();
      web.evaluateJavascript("dispatchEvent(new CustomEvent('healthapp-token',{detail:" + detail + "}))", null);
    } catch (org.json.JSONException e) { throw new IllegalStateException(e); }
  }

  /* ---------- 웹에서 부르는 기능 ---------- */

  private class Bridge {
    /** 방금 고른 영상들의 이름과 날짜. 고른 순서와 같다. */
    @JavascriptInterface public String picked() { return picked; }

    /** 공유로 받은 영상 목록. 내용은 SHARED 주소에서 읽는다. */
    @JavascriptInterface public String shared() {
      synchronized (shared) { return describe(shared).toString(); }
    }
    @JavascriptInterface public void sharedDone() { synchronized (shared) { shared.clear(); } }

    /** 드라이브 권한을 healthapp-token 이벤트로 돌려준다. ask 면 계정부터 고른다. stale 은 구글이 거절한 권한. */
    @JavascriptInterface public void driveToken(boolean ask, String stale) {
      runOnUiThread(() -> {
        if (!stale.isEmpty()) AccountManager.get(MainActivity.this).invalidateAuthToken(GOOGLE, stale);
        String name = prefs().getString("account", null);
        if (!ask) {
          if (name == null) tell(null, "none"); else askToken(name, false);
          return;
        }
        try {
          startActivityForResult(AccountManager.newChooseAccountIntent(name == null ? null : new Account(name, GOOGLE), null, new String[] {GOOGLE}, null, null, null, null), ACCOUNT);
        } catch (ActivityNotFoundException e) { tell(null, "no account picker"); }
      });
    }
    @JavascriptInterface public void driveForget() { prefs().edit().clear().apply(); }
    /** 카카오톡의 친구 고르기 화면을 바로 연다. 카카오톡이 없으면 false */
    @JavascriptInterface public boolean kakao(String text) {
      try {
        startActivity(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text).setPackage("com.kakao.talk"));
        return true;
      } catch (ActivityNotFoundException e) { return false; }
    }

    @JavascriptInterface public void send(String text) {
      startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null));
    }

    /** 영상함을 홈 화면 바로가기로 만든다. */
    @JavascriptInterface public boolean pin(String name, String url) {
      ShortcutManager m = getSystemService(ShortcutManager.class);
      if (!ours(Uri.parse(url)) || name.isEmpty() || !m.isRequestPinShortcutSupported()) return false;
      Intent open = new Intent(MainActivity.this, MainActivity.class).setAction(Intent.ACTION_VIEW).putExtra("url", url);
      return m.requestPinShortcut(new ShortcutInfo.Builder(MainActivity.this, url).setShortLabel(name)
          .setIcon(Icon.createWithResource(MainActivity.this, R.mipmap.icon)).setIntent(open).build(), null);
    }
  }

  /* ---------- 페이지 ---------- */

  private class Pages extends WebViewClient {
    @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
      if (ours(r.getUrl())) return false;
      try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); } catch (ActivityNotFoundException e) { /* 열 앱이 없음 */ }
      return true;
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
      if (!r.getUrl().toString().startsWith(SHARED)) return null;
      try {
        Uri u;
        synchronized (shared) { u = shared.get(Integer.parseInt(r.getUrl().getLastPathSegment())); }
        WebResourceResponse out = new WebResourceResponse("video/mp4", null, getContentResolver().openInputStream(u));
        out.setResponseHeaders(Map.of("Access-Control-Allow-Origin", "https://unifor01-oki.github.io"));
        return out;
      } catch (Exception e) {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Map.of(), null);
      }
    }

    @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
      if (!r.isForMainFrame()) return;
      v.loadDataWithBaseURL(null, "<meta name=viewport content='width=device-width'><body style='background:#f3eeec;color:#2b161b;font:17px/1.6 sans-serif;padding:30vh 28px'>"
          + "<h2>인터넷 연결이 필요합니다</h2><p>처음 열 때만 인터넷이 필요합니다. 연결한 뒤 다시 열어 주세요.</p>"
          + "<p><a style='color:#74203a' href='" + HOME + "'>다시 열기</a>", "text/html", "utf-8", null);
    }
  }

  private class Chrome extends WebChromeClient {
    @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
      answer(null);
      waiting = done;
      String[] types = p.getAcceptTypes();
      boolean gallery = types != null && types.length > 0 && "video/*".equals(types[0]);
      choose(p.isCaptureEnabled(), gallery, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
      return true;
    }

    @Override public void onShowCustomView(View view, CustomViewCallback done) {
      if (full != null) { done.onCustomViewHidden(); return; }
      full = view;
      fullDone = done;
      full.setBackgroundColor(0xff000000);
      root.addView(full, new ViewGroup.LayoutParams(-1, -1));
      bars(false);
    }
    @Override public void onHideCustomView() {
      if (full == null) return;
      root.removeView(full);
      full = null;
      bars(true);
      fullDone.onCustomViewHidden();
    }
  }

  private void bars(boolean show) {
    if (android.os.Build.VERSION.SDK_INT < 30) {
      getWindow().getDecorView().setSystemUiVisibility(show ? View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
          : View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
      return;
    }
    WindowInsetsController c = getWindow().getInsetsController();
    c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    if (show) c.show(WindowInsets.Type.systemBars()); else c.hide(WindowInsets.Type.systemBars());
  }

  // 뒤로 가기: 전체 화면 → 열린 창 → 이전 화면 → 앱 닫기
  @Override public void onBackPressed() {
    if (full != null) { web.evaluateJavascript("document.exitFullscreen()", null); return; }
    web.evaluateJavascript("(()=>{const d=[...document.querySelectorAll('dialog[open]')].pop();if(d)d.close();return !!d})()", closed -> {
      if ("true".equals(closed)) return;
      if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
    });
  }

  @Override protected void onPause() {
    super.onPause();
    web.evaluateJavascript("document.querySelectorAll('video').forEach(v=>v.pause())", null);
  }

  @Override protected void onDestroy() {
    answer(null);
    web.destroy();
    super.onDestroy();
  }
}
