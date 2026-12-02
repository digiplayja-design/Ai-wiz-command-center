import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:ai_wiz_command_center/main.dart' as app;
import 'package:ai_wiz_command_center/auth/korlix_hub_update.dart';

void main() {
  testWidgets(
    'hub sign-in and session renewal send the installed native build',
    (t) async {
      SharedPreferences.setMockInitialValues({});
      PackageInfo.setMockInitialValues(
        appName: 'Korlix AI',
        packageName: 'com.korlixdeveloper.korlixai',
        version: '12.0.7',
        buildNumber: '151',
        buildSignature: '',
      );
      await t.pumpWidget(
        MaterialApp(
          home: KorlixHubUpdate(
            baseUrl: 'https://fixture.test',
            client: MockClient(
              (_) async => http.Response('{"minimumBuild":0}', 200),
            ),
            child: const SizedBox(),
          ),
        ),
      );
      await t.pumpAndSettle();
      await app.KorlixDeviceStore.ensureLoaded();
      final headers = app.KorlixDeviceStore.headers();
      expect(headers['X-Korlix-Hub-Build'], '151');
      expect(headers['X-Korlix-Platform'], 'android');
      expect(
        headers['X-Korlix-Device-Id'],
        matches(RegExp(r'^korlix_\d{12,14}_\d{1,10}$')),
      );
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );
  for (final platform in [TargetPlatform.android, TargetPlatform.iOS]) {
    testWidgets('minimum build, store and rollback work on ${platform.name}', (
      t,
    ) async {
      SharedPreferences.setMockInitialValues({});
      var minimum = 151, offline = false;
      Uri? store;
      final client = MockClient((request) async {
        expect(
          request.url.path,
          '/api/hub/update-policy/${platform.name.toLowerCase()}',
        );
        if (offline) throw http.ClientException('offline');
        return http.Response(jsonEncode({'minimumBuild': minimum}), 200);
      });
      await t.pumpWidget(
        MaterialApp(
          home: KorlixHubUpdate(
            baseUrl: 'https://fixture.test',
            client: client,
            installedBuild: () async => 150,
            openStore: (u) async {
              store = u;
              return true;
            },
            child: const Text('Hub is open'),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Update Korlix AI'), findsOneWidget);
      expect(find.text('Hub is open'), findsNothing);
      await t.tap(find.byType(FilledButton));
      await t.pumpAndSettle();
      expect(
        store?.host,
        platform == TargetPlatform.iOS ? 'apps.apple.com' : 'play.google.com',
      );
      offline = true;
      await t.tap(find.text('Check again'));
      await t.pumpAndSettle();
      expect(find.text('Update Korlix AI'), findsOneWidget);
      offline = false;
      minimum = 0;
      await t.tap(find.text('Check again'));
      await t.pumpAndSettle();
      expect(find.text('Hub is open'), findsOneWidget);
    }, variant: TargetPlatformVariant.only(platform));
  }
}
