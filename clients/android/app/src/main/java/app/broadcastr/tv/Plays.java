// What this device can play by itself, for the page and the server to go by (packages/web/src/shell/shell.ts): the kinds
// of picture it has a chip for, how large, and the sound it can decode. Whatever isn't here the server converts.
package app.broadcastr.tv;

import android.media.MediaCodecInfo;
import android.media.MediaCodecInfo.CodecProfileLevel;
import android.media.MediaCodecList;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

final class Plays {
  /** Android's names, and the server's for the same */
  private static final Map<String, String> PICTURES = new LinkedHashMap<>();
  private static final Map<String, String> SOUNDS = new LinkedHashMap<>();
  static {
    PICTURES.put("video/avc", "h264");
    PICTURES.put("video/hevc", "hevc");
    PICTURES.put("video/mpeg2", "mpeg2video");
    PICTURES.put("video/x-vnd.on2.vp9", "vp9");
    PICTURES.put("video/av01", "av1");
    SOUNDS.put("audio/mp4a-latm", "aac");
    SOUNDS.put("audio/mpeg", "mp3");
    SOUNDS.put("audio/mpeg-l2", "mp2");
    SOUNDS.put("audio/ac3", "ac3");
    SOUNDS.put("audio/eac3", "eac3");
    SOUNDS.put("audio/vnd.dts", "dts");
    SOUNDS.put("audio/true-hd", "truehd");
    SOUNDS.put("audio/opus", "opus");
    SOUNDS.put("audio/flac", "flac");
    SOUNDS.put("audio/vorbis", "vorbis");
  }

  /** The containers the player reads (Picture.java) */
  private static final String[] CONTAINERS = { "mp4", "mkv", "webm", "ts" };

  private static Plays known;
  /** (Looked up once: a small stick takes its time over the list) */
  static synchronized Plays here () {
    if (known == null) known = new Plays();
    return known;
  }

  private final Map<String, Integer> tallest = new LinkedHashMap<>();
  private final Set<String> video = new LinkedHashSet<>();
  private final Set<String> audio = new LinkedHashSet<>();

  private Plays () {
    video.add("h264");
    audio.add("aac");
    audio.add("mp3");
    try {
      for (MediaCodecInfo codec : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
        if (codec.isEncoder()) continue;
        for (String type : codec.getSupportedTypes()) look(codec, type);
      }
    } catch (RuntimeException e) {
      // (a device that won't say: the server converts the rest)
    }
  }

  private void look (MediaCodecInfo codec, String type) {
    String name = type.toLowerCase(Locale.ROOT);
    if (SOUNDS.containsKey(name)) { audio.add(SOUNDS.get(name)); return; }
    String kind = PICTURES.get(name);
    if (kind == null || !onChip(codec)) return;
    MediaCodecInfo.CodecCapabilities can = codec.getCapabilitiesForType(type);
    MediaCodecInfo.VideoCapabilities size = can.getVideoCapabilities();
    if (size == null) return;
    int high = size.isSizeSupported(3840, 2160) ? 2160 : size.isSizeSupported(1920, 1080) ? 1088 : 720;
    Integer before = tallest.get(kind);
    if (before == null || before < high) tallest.put(kind, high);
    video.add(kind);
    for (CodecProfileLevel level : can.profileLevels) if (tenBits(kind, level.profile)) video.add(kind + "-10");
  }

  private static boolean tenBits (String kind, int profile) {
    if (kind.equals("h264")) return profile == CodecProfileLevel.AVCProfileHigh10;
    return kind.equals("hevc")
      && (profile == CodecProfileLevel.HEVCProfileMain10 || profile == CodecProfileLevel.HEVCProfileMain10HDR10);
  }

  private static boolean onChip (MediaCodecInfo codec) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return codec.isHardwareAccelerated();
    String name = codec.getName().toLowerCase(Locale.ROOT);
    return !name.startsWith("omx.google.") && !name.startsWith("c2.android.") && !name.contains(".sw.");
  }

  /** The kinds of picture a live channel may have */
  JSONArray channels () {
    JSONArray kinds = new JSONArray();
    for (String kind : new String[] { "h264", "hevc", "mpeg2video" }) if (video.contains(kind)) kinds.put(kind);
    return kinds;
  }

  JSONObject films () {
    try {
      return new JSONObject().put("video", new JSONArray(video)).put("audio", new JSONArray(audio))
        .put("containers", new JSONArray(CONTAINERS)).put("tallest", new JSONObject(tallest));
    } catch (JSONException e) {
      return new JSONObject();
    }
  }
}
