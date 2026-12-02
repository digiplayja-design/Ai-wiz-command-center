import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:ai_wiz_command_center/auth/korlix_hub_update.dart';

void main() {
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
