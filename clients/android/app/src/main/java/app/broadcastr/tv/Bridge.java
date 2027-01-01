// What the app and the page say to each other: the contract in packages/web/src/shell/shell.ts,
// which every shell keeps, so the web client sees no difference between them.
//
// The page expects what a Windows WebView offers (window.chrome.webview, with postMessage and
// 'message' events) and window.broadcastrHost, both there before its own scripts run. Android
// offers a messaging object of its own (AndroidX WebKit's web message listener), and only to pages
// from the origins it is given: here the one server. A script run before each of that server's
// pages dresses it up as the page expects. Pages from anywhere else get nothing.
package app.broadcastr.tv;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Build;
import android.webkit.WebView;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;

import java.util.Collections;
import java.util.Locale;
import java.util.Set;

final class Bridge {
  interface Listener {
    /** A word from the page: 'chooseServer', 'awake:on', 'leave'… */
    void heard (String word);
  }

  private static final String NAME = "broadcastrShell";

  /** Can this WebView do it? (Its updates come from the Play Store; a TV left without them may be too old) */
  static boolean supported () {
    return WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
      && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
  }

  private final WebView web;
  private final Listener listener;
  private ScriptHandler script;
  private boolean listening;
  /** The way back to the page now on screen: known once it has said hello */
  private JavaScriptReplyProxy page;

  Bridge (WebView web, Listener listener) {
    this.web = web;
    this.listener = listener;
  }

  /** Talk to pages from this server only (and from no other, including one before it) */
  void attach (String origin, String version) {
    detach();
    Set<String> only = Collections.singleton(origin);
    WebViewCompat.addWebMessageListener(web, NAME, only, (view, message, from, mainFrame, reply) -> {
      String word = message.getData();
      if (word == null) return;
      // tv.html is the page on screen; the web client inside it talks through it (shell.ts)
      if (mainFrame) page = reply;
      if (!word.equals("hello")) listener.heard(word);
    });
    listening = true;
    script = WebViewCompat.addDocumentStartJavaScript(web, adapter(version, memory(web.getContext())), only);
  }

  void detach () {
    if (listening) WebViewCompat.removeWebMessageListener(web, NAME);
    listening = false;
    if (script != null) script.remove();
    script = null;
    page = null;
  }

  /** Has the page on screen said hello? (Until then it can't be told anything, Back included) */
  boolean ready () {
    return page != null;
  }

  /** A word to the page: 'back', 'key:ok:down', 'gone'… */
  void say (String word) {
    if (page == null) return;
    try {
      page.postMessage(word);
    } catch (Exception e) {
      // The page has gone (it is being loaded again): it says hello when it is back
      page = null;
    }
  }

  /** The page was left (loaded again, or another one): what came from the old one is gone */
  void pageLeft () {
    page = null;
  }

  /** Run before every script of the server's pages: window.broadcastrHost and window.chrome.webview */
  private static String adapter (String version, long memory) {
    String host = "{ platform: 'android', version: " + JSONObject.quote(version)
      + ", model: " + JSONObject.quote(model()) + ", tv: true, memory: " + memory
      + ", shows: " + Plays.here().channels() + ", films: " + Plays.here().films() + " }";
    return "(function () {\n"
      + "  var shell = window." + NAME + "\n"
      + "  if (!shell || window.broadcastrHost) return\n"
      + "  window.broadcastrHost = " + host + "\n"
      + "  var heard = []\n"
      + "  shell.onmessage = function (e) {\n"
      + "    heard.slice().forEach(function (fn) { try { fn({ data: e.data }) } catch (x) { console.error(x) } })\n"
      + "  }\n"
      + "  window.chrome = window.chrome || {}\n"
      + "  window.chrome.webview = {\n"
      + "    postMessage: function (word) { shell.postMessage(String(word)) },\n"
      + "    addEventListener: function (type, fn) { if (type === 'message') heard.push(fn) },\n"
      + "    removeEventListener: function (type, fn) { var i = heard.indexOf(fn); if (i >= 0) heard.splice(i, 1) }\n"
      + "  }\n"
      // Only the page on screen says hello: that is the one the app answers
      + "  if (window === window.top) shell.postMessage('hello')\n"
      + "})()";
  }

  /** This device's memory in megabytes: with little of it the page draws less (web/src/lib/smallDevice.ts) */
  static long memory (Context context) {
    ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
    ((ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE)).getMemoryInfo(info);
    return info.totalMem / (1024 * 1024);
  }

  /** "Chromecast", "SHIELD Android TV": what the device calls itself, for Activity → Devices */
  private static String model () {
    String model = Build.MODEL == null ? "" : Build.MODEL.trim();
    String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
    if (model.isEmpty()) return maker;
    if (maker.isEmpty() || model.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT))) return model;
    // (a maker's name in front only where the model alone says little: "Sony BRAVIA 4K VH2")
    return maker.substring(0, 1).toUpperCase(Locale.ROOT) + maker.substring(1) + " " + model;
  }
}
