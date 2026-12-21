package io.github.dvdmsv.cajadeherramientas;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.bouncycastle.asn1.x500.X500Name;
import org.bouncycastle.asn1.x509.Extension;
import org.bouncycastle.asn1.x509.GeneralName;
import org.bouncycastle.asn1.x509.GeneralNames;
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter;
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder;
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder;
import org.junit.Test;
import org.junit.runner.RunWith;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocketFactory;
import javax.net.ssl.TrustManagerFactory;
import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.math.BigInteger;
import java.net.InetAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.cert.Certificate;
import java.util.Date;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class SelloTiempoAndroidTest {
    @Test
    public void cancelarCierraUnaConexionHttpsEnCabecerasYEnCuerpo() throws Exception {
        var sslAnterior = HttpsURLConnection.getDefaultSSLSocketFactory();
        try {
            var servidor = tlsDePrueba();
            comprobarCancelacion(servidor, false);
            comprobarCancelacion(servidor, true);
        } finally {
            HttpsURLConnection.setDefaultSSLSocketFactory(sslAnterior);
        }
    }

    private static void comprobarCancelacion(SSLServerSocketFactory sockets, boolean enviarCabeceras) throws Exception {
        var executor = Executors.newFixedThreadPool(3);
        var recibida = new CountDownLatch(1);
        var terminar = new CountDownLatch(1);
        var consulta = new SellarPdf.ConexionTiempo(new AtomicBoolean());
        try (var servidor = sockets.createServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            var espera = executor.submit(() -> {
                try (var cliente = servidor.accept()) {
                    cliente.setSoTimeout(5000);
                    var entrada = new DataInputStream(new BufferedInputStream(cliente.getInputStream()));
                    int longitud = 0;
                    String cabecera;
                    do {
                        cabecera = linea(entrada);
                        if (cabecera.regionMatches(true, 0, "Content-Length:", 0, 15)) {
                            longitud = Integer.parseInt(cabecera.substring(15).trim());
                        }
                    } while (!cabecera.isEmpty());
                    if (longitud < 32 || longitud >= 200) throw new IOException("Huella de prueba inesperada.");
                    entrada.readFully(new byte[longitud]);
                    if (enviarCabeceras) {
                        var salida = cliente.getOutputStream();
                        salida.write(("HTTP/1.1 200 OK\r\nContent-Type: application/timestamp-reply\r\n"
                            + "Content-Length: 100\r\nConnection: close\r\n\r\nX").getBytes(StandardCharsets.US_ASCII));
                        salida.flush();
                    }
                    recibida.countDown();
                    terminar.await(10, TimeUnit.SECONDS);
                }
                return null;
            });
            URI url = URI.create("https://127.0.0.1:" + servidor.getLocalPort() + "/sello");
            var trabajo = executor.submit(() -> SellarPdf.tiempo(new byte[32], url, consulta));
            assertTrue("La autoridad local debe recibir la solicitud", recibida.await(5, TimeUnit.SECONDS));
            assertFalse(trabajo.isDone());
            executor.submit(consulta::cancelar).get(4, TimeUnit.SECONDS);
            var error = assertThrows(ExecutionException.class, () -> trabajo.get(4, TimeUnit.SECONDS));
            assertEquals("Operación cancelada.", error.getCause().getMessage());
            terminar.countDown();
            espera.get(5, TimeUnit.SECONDS);
        } finally {
            terminar.countDown();
            executor.shutdownNow();
        }
    }

    private static String linea(DataInputStream entrada) throws IOException {
        var texto = new StringBuilder();
        for (int c; (c = entrada.readUnsignedByte()) != '\n';) {
            if (texto.length() >= 8192) throw new IOException("Cabecera de prueba demasiado larga.");
            if (c != '\r') texto.append((char) c);
        }
        return texto.toString();
    }

    private static SSLServerSocketFactory tlsDePrueba() throws Exception {
        var generador = KeyPairGenerator.getInstance("RSA");
        generador.initialize(2048);
        var claves = generador.generateKeyPair();
        var titular = new X500Name("CN=Prueba local de sello de tiempo");
        long ahora = System.currentTimeMillis();
        long unDia = TimeUnit.DAYS.toMillis(1);
        var certificado = new JcaX509v3CertificateBuilder(titular, BigInteger.ONE,
            new Date(ahora - unDia), new Date(ahora + unDia), titular, claves.getPublic());
        certificado.addExtension(Extension.subjectAlternativeName, false,
            new GeneralNames(new GeneralName(GeneralName.iPAddress, "127.0.0.1")));
        var x509 = new JcaX509CertificateConverter().setProvider(FirmasPdf.BC).getCertificate(
            certificado.build(new JcaContentSignerBuilder("SHA256withRSA").build(claves.getPrivate())));

        char[] clave = "prueba-local".toCharArray();
        var almacenServidor = KeyStore.getInstance("PKCS12");
        almacenServidor.load(null);
        almacenServidor.setKeyEntry("prueba", claves.getPrivate(), clave, new Certificate[]{x509});
        var clavesServidor = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        clavesServidor.init(almacenServidor, clave);
        var servidor = SSLContext.getInstance("TLS");
        servidor.init(clavesServidor.getKeyManagers(), null, null);

        var almacenCliente = KeyStore.getInstance("PKCS12");
        almacenCliente.load(null);
        almacenCliente.setCertificateEntry("prueba", x509);
        var confianzaCliente = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        confianzaCliente.init(almacenCliente);
        var cliente = SSLContext.getInstance("TLS");
        cliente.init(null, confianzaCliente.getTrustManagers(), null);
        HttpsURLConnection.setDefaultSSLSocketFactory(cliente.getSocketFactory());
        return servidor.getServerSocketFactory();
    }
}
