// Harness paritas piksel target flutter (spec-flutter-codegen story 2). `lib/cases.dart` dan `lib/cases/**` ditulis
// tests/flutter-parity.test.ts dari keluaran @lakar/codegen; tes ini merender tiap kasus pada DPR 1 dan menulis PNG ke
// build/parity/<nama>.png untuk dibandingkan dengan render acuan Chromium di sisi Node.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lakar_flutter_parity/cases.dart';

// Gaya teks leluhur yang sengaja berbeda dari desain (seperti `bodyMedium` Material di bawah `Scaffold`): keluaran
// harus memutus pewarisannya sendiri, jadi kasus tetap cocok piksel dengan render Chromium.
const _hostileText = TextStyle(fontSize: 31, letterSpacing: 2.5, wordSpacing: 4, height: 2, color: Color(0xFFFF00FF), fontStyle: FontStyle.italic);

Future<void> _loadFonts() async {
  for (final MapEntry(key: family, value: files) in parityFonts.entries) {
    final loader = FontLoader(family);
    for (final f in files) {
      loader.addFont(Future.value(ByteData.sublistView(File(f).readAsBytesSync())));
    }
    await loader.load();
  }
}

void main() {
  setUpAll(_loadFonts);
  Directory('build/parity').createSync(recursive: true);

  for (final c in parityCases) {
    testWidgets(c.name, (tester) async {
      debugDisableShadows = false;
      addTearDown(() => debugDisableShadows = true);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = Size(c.width ?? 1440, c.height ?? 4000);
      addTearDown(tester.view.reset);
      final key = GlobalKey();
      await tester.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: DefaultTextStyle(
            style: _hostileText,
            textAlign: TextAlign.center,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            child: Align(alignment: Alignment.topLeft, child: RepaintBoundary(key: key, child: c.build())),
          ),
        ),
      );
      final context = tester.element(find.byKey(key));
      await tester.runAsync(() async {
        for (final a in c.assets) {
          await precacheImage(AssetImage(a), context);
        }
        // flutter_svg menyiapkan gambar secara asinkron: beri waktu beberapa giliran event loop.
        for (var i = 0; i < 10; i++) {
          await Future<void>.delayed(const Duration(milliseconds: 20));
        }
      });
      await tester.pumpAndSettle();
      final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(key));
      await tester.runAsync(() async {
        final image = await boundary.toImage(pixelRatio: 1);
        final data = await image.toByteData(format: ui.ImageByteFormat.png);
        File('build/parity/${c.name}.png').writeAsBytesSync(data!.buffer.asUint8List());
      });
    });
  }
}
