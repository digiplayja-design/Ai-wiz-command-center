import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:ai_wiz_command_center/social/social_client.dart';
import 'package:ai_wiz_command_center/social/social_screen.dart';
import 'social_test.dart' as fixtures;

class _PreviewClient extends SocialClient {
  _PreviewClient(this.joined)
      : super(baseUrl: 'https://example.invalid', headersBuilder: () => {'Authorization':'Bearer fixture'});
  final bool joined;
  final requests = <String>[];

  @override
  Future<SocialMap> get(String action, [SocialMap data = const {}]) async =>
      action == 'bootstrap'
          ? {'profile': joined ? fixtures.me : null, 'categories': []}
          : {'items': [], 'signals': []};

  @override
  Future<SocialMap> post(String action, [SocialMap data = const {}]) async {
    if (action != 'ai_team') return {};
    requests.add(data['action'] as String);
    return {
      'profiles': [
        for (final (id, name, department) in [
          ('ops01','Nova','Operations'), ('tech01','Rici','Technology'),
          ('mkt01','Jasmine','Marketing')
        ])
          {'is_ai':true,'agent_id':id, 'name':name,'handle':'${name.toLowerCase()}_ai',
           'department':department,'role':'Lead','bio':'Guide','greeting':'Hello'}
      ],
      'can_message': false,
      'is_owner': false,
    };
  }
}

void main(){
  setUp(() => SharedPreferences.setMockInitialValues({}));
  for (final messenger in [false]) {
    testWidgets('Team on first screen, private chat stays restricted. Messenger $messenger', (tester) async {
      final c = _PreviewClient(true);
      await fixtures.mount(tester, SocialScreen(client:c), width:390);
      final entry = find.byKey(const Key('social-ai-team'));
      expect(entry.hitTestable(), findsOneWidget);
      expect(find.text('Rici and Nova + 1 more'), findsOneWidget);
      await tester.tap(entry);
      await tester.pumpAndSettle();
      expect(find.text('3 AI profiles'), findsOneWidget);
      expect(find.byTooltip('Manage AI chat access'), findsNothing);
      expect(c.requests.every((a) => a == 'profiles'), isTrue);
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.tap(find.text('People').last);
      await tester.pumpAndSettle();
      final field = find.byType(TextField).first;
      await tester.ensureVisible(field);
      await tester.pumpAndSettle();
      await tester.enterText(field, 'nova');
      await tester.pumpAndSettle();
      await tester.ensureVisible(entry);
      await tester.pumpAndSettle();
      expect(find.text('Nova · Lead'), findsOneWidget);
      await tester.ensureVisible(entry);
      await tester.pumpAndSettle();
      await tester.tap(entry);
      await tester.pumpAndSettle();
      expect(find.text('1 AI profile'), findsOneWidget);
      expect(find.text('@nova_ai'), findsOneWidget);
      c.invalidateSession();
      await tester.pumpAndSettle();
      expect(find.text('@nova_ai'), findsNothing);
      expect(tester.takeException(), isNull);
    });
  }
  testWidgets('No directory or background lookup before Social membership', (tester) async {
    final c = _PreviewClient(false);
    await fixtures.mount(tester, SocialScreen(client:c));
    expect(find.byKey(const Key('social-ai-team')), findsNothing);
    expect(c.requests, isEmpty);
  });
}
