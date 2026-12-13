import com.google.crypto.tink.subtle.AesGcmHkdfStreaming;
import java.nio.file.*;
import java.nio.channels.Channels;
import java.io.*;
import java.nio.charset.StandardCharsets;

public class MediaFixture {
  public static void main(String[] args) throws Exception {
    var folder = Path.of(args[0]);
    var key = Files.readAllBytes(folder.resolve("key.bin"));
    var primitive = new AesGcmHkdfStreaming(key, "HmacSha256", 32, 1 << 20, 0);
    var aad = "rinowa-media-v1".getBytes(StandardCharsets.UTF_8);
    if (args[1].equals("seal")) {
      try (var out = primitive.newEncryptingStream(Files.newOutputStream(folder.resolve("java.bin")), aad)) {
        Files.copy(folder.resolve("plain.bin"), out);
      }
    } else {
      try (var in = Channels.newInputStream(primitive.newDecryptingChannel(Files.newByteChannel(folder.resolve("web.bin")), aad))) {
        Files.write(folder.resolve("opened.bin"), in.readAllBytes());
      }
    }
  }
}
