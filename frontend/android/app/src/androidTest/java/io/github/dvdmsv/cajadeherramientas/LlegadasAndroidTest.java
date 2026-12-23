package io.github.dvdmsv.cajadeherramientas;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;

import static org.junit.Assert.assertEquals;

@RunWith(AndroidJUnit4.class)
public class LlegadasAndroidTest {
    private static final Uri PRIMERA = Uri.parse("content://documentos/1");
    private static final Uri SEGUNDA = Uri.parse("content://documentos/2");

    @Test
    public void recogeArchivosEnClipDataSinExtraStream() {
        Intent intent = new Intent(Intent.ACTION_SEND).setType("application/octet-stream");
        intent.setClipData(ClipData.newRawUri("PDF", PRIMERA));
        assertEquals(Collections.singletonList(PRIMERA), LlegadasPlugin.uris(intent));
    }

    @Test
    public void conservaElOrdenYEliminaDuplicadosYUriSinPermisoDeProveedor() {
        Intent intent = new Intent(Intent.ACTION_SEND_MULTIPLE);
        intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, new ArrayList<>(Collections.singletonList(PRIMERA)));
        ClipData datos = ClipData.newRawUri("PDF", PRIMERA);
        datos.addItem(new ClipData.Item(Uri.parse("file:///documento.pdf")));
        datos.addItem(new ClipData.Item(SEGUNDA));
        intent.setClipData(datos);
        assertEquals(Arrays.asList(PRIMERA, SEGUNDA), LlegadasPlugin.uris(intent));
    }

    @Test
    public void soloRecogeDocumentosConUnaAccionDeApertura() {
        Intent intent = new Intent(Intent.ACTION_MAIN);
        intent.setClipData(ClipData.newRawUri("PDF", PRIMERA));
        assertEquals(Collections.emptyList(), LlegadasPlugin.uris(intent));
        intent.setAction(Intent.ACTION_VIEW).setData(SEGUNDA);
        assertEquals(Arrays.asList(SEGUNDA, PRIMERA), LlegadasPlugin.uris(intent));
    }
}
