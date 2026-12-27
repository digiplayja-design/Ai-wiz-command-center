import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ai_wiz_command_center/social/social_ai_team.dart';
import 'package:ai_wiz_command_center/social/social_client.dart';
import 'package:ai_wiz_command_center/theme/korlix_theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Fixture extends SocialClient {
  _Fixture({this.canChat = false, this.owner = false})
      : super(baseUrl: 'https://example.invalid', headersBuilder: () => {});
  final bool canChat, owner;
  bool approved = false, denied = false, queued = false, timeout = false;
  bool includeNova = false, fullRoster = false, profilesOffline = false;
  bool wrongThread = false;
  SocialMap? workdesk;
  Completer<SocialMap>? deferredHistory;
  final calls = <SocialMap>[];
  static const departments = {
    'tech': 'Technology', 'mkt': 'Marketing', 'rev': 'Revenue',
  };
  static const nova = {
    'agent_id': 'ops01', 'name': 'Nova', 'handle': 'nova_ai',
    'is_ai': true, 'department': 'Operations', 'role': 'AI Workforce Supervisor',
    'bio': 'I can help plan a workday.', 'greeting': 'Would you like a blank report?',
    'following': false,
  };
  static const member = {
    'profile_id': '11111111-1111-4111-8111-111111111111',
    'name': 'Test Member',
    'handle': 'test_member',
  };

  @override
  Future<SocialMap> post(String action, [SocialMap data = const {}]) async {
    expect(action, 'ai_team');
    calls.add(data);
    switch (data['action']) {
      case 'profiles':
        if (profilesOffline) throw const SocialException('Offline', 503);
        return {
          'can_message': canChat,
          'is_owner': owner,
          'workdesk': workdesk,
          'profiles': [
            if (includeNova || fullRoster) nova,
            if (fullRoster) ...[
              {...nova, 'agent_id': 'tech01', 'name': 'Human', 'is_ai': false},
              {...nova, 'agent_id': 'ops99', 'name': 'Invalid'},
              nova,
              for (final dept in departments.entries)
                for (var n = dept.key == 'tech' ? 2 : 1; n <= 10; n++)
                  {
                    ...nova,
                    'agent_id': '${dept.key}${n.toString().padLeft(2, '0')}',
                    'department': dept.value,
                    'name': '${dept.value} $n',
                    'role': '${dept.value} specialist',
                    'handle': '${dept.key}${n}_ai',
                  },
            ],
            {
              'agent_id': 'tech01',
              'name': 'Rici',
              'handle': 'rici_ai',
              'is_ai': true,
              'department': 'Technology',
              'role': 'Chief Technology Officer',
              'bio': 'I help with apps.',
              'greeting': 'How can I help?',
              'following': false,
            },
          ],
        };
      case 'follow':
      case 'unfollow':
        return {'agent_id': data['agent_id'], 'following': data['action'] == 'follow'};
      case 'history':
        if (denied) throw const SocialException('Denied', 403);
        if (deferredHistory != null) return deferredHistory!.future;
        return {
          'workdesk': workdesk,
          'messages': [
            if (wrongThread)
              {'agent_id': 'ops01', 'role': 'assistant', 'content': 'Wrong thread'}
            else if (queued)
              {'role': 'user', 'content': 'Draft message', 'status': 'queued'}
            else if (calls.any((c) => c['action'] == 'send'))
              {'id':'00000000-1111-4222-8333-444444444444', 'role':'assistant',
               'content':'Test response','status':'done'},
          ],
        };
      case 'report':
        return {'ok':true, 'reportId':'korlix_report_00000000-1111-4222-8333-555555555555'};
      case 'send':
        if (timeout) throw const SocialException('Timed out');
        return {'id': 'turn-id', 'status': 'queued'};
      case 'approvals':
        return {'approvals': [if (approved) member]};
      case 'resolve':
        return member;
      case 'grant':
      case 'revoke':
        approved = data['action'] == 'grant';
        return {'profile_id': member['profile_id'], 'approved': approved};
      default:
        throw StateError('Unexpected Social API action');
    }
  }
}

Future<void> _tap(WidgetTester tester, Finder finder) async {
  await Scrollable.ensureVisible(tester.element(finder), alignment: 0.5);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

Future<void> _start(WidgetTester tester, _Fixture api, {String query = ''}) async {
  SharedPreferences.setMockInitialValues({});
  addTearDown(api.dispose);
  await tester.pumpWidget(MaterialApp(
    theme: korlixBuildTheme('lavender_mist'),
    home: Scaffold(
      body: Builder(builder: (context) => TextButton(
        onPressed: () => openSocialAiTeam(context, api, initialQuery: query),
        child: const Text('Open team'),
      )),
    ),
  ));
  await _tap(tester, find.text('Open team'));
}

void main() {
  const notice = {
    'pending': 2,
    'url': 'https://fixture.digiplayja.chatgpt.site/#daily-log',
  };

  testWidgets('All 31 agents are searchable by handle, role and department', (tester) async {
    final api = _Fixture()..fullRoster = true;
    await _start(tester, api, query: '@Nova_AI');
    expect(find.text('1 AI profile'), findsOneWidget);
    expect(find.text('Nova'), findsOneWidget);
    await _tap(tester, find.byTooltip('Clear search'));
    expect(find.text('31 AI profiles'), findsOneWidget);
    expect(find.text('Rici'), findsOneWidget);
    expect(find.text('Nova'), findsOneWidget);
    expect(find.text('Human'), findsNothing);
    await _tap(tester, find.text('Marketing'));
    expect(find.text('10 AI profiles'), findsOneWidget);
    await _tap(tester, find.text('All'));
    await tester.enterText(find.byType(TextField), 'workforce supervisor');
    await tester.pumpAndSettle();
    expect(find.text('Nova'), findsOneWidget);
    expect(find.text('Rici'), findsNothing);
    expect(api.calls, [{'action': 'profiles'}]);
  });

  testWidgets('A failed directory refresh hides stale profiles and access controls',
      (tester) async {
    final api = _Fixture(owner: true, canChat: true);
    await _start(tester, api);
    api.profilesOffline = true;
    await _tap(tester, find.byTooltip('Refresh team'));
    expect(find.text('Rici'), findsNothing);
    expect(find.byTooltip('Manage AI chat access'), findsNothing);
    expect(find.text('Message AI'), findsNothing);
    api.profilesOffline = false;
    await _tap(tester, find.text('Try again'));
    expect(find.text('Rici'), findsOneWidget);
  });

  testWidgets('Nova supports a private reminder and a separate general topic chat', (tester) async {
    final api = _Fixture(canChat: true)
      ..includeNova = true
      ..workdesk = notice;
    await _start(tester, api, query: 'Nova');
    expect(find.text('Open Workdesk'), findsOneWidget);
    await _tap(tester, find.text('Message AI'));
    expect(find.textContaining('2 entries'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'A checklist');
    await _tap(tester, find.byTooltip('Review and send'));
    expect(find.text('Share a general topic with OpenAI?'), findsOneWidget);
    await _tap(tester, find.text('Agree and send'));
    final send = api.calls.singleWhere((row) => row['action'] == 'send');
    expect(send['request_id'], isA<String>());
    expect(send, {
      'action': 'send', 'agent_id': 'ops01', 'request_id': send['request_id'],
      'consent': true, 'content': 'A checklist',
    });
    api.workdesk = {'pending': 0};
    await _tap(tester, find.byTooltip('Refresh replies'));
    expect(find.text('Open Workdesk'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('An owner or follower cannot see a Workdesk reminder', (tester) async {
    final api = _Fixture(canChat: true, owner: true)
      ..includeNova = true
      ..workdesk = notice;
    await _start(tester, api, query: 'Nova');
    expect(find.text('Open Workdesk'), findsNothing);
    await _tap(tester, find.text('Message AI'));
    expect(find.textContaining('2 entries'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
    final follower = _Fixture()
      ..includeNova = true
      ..workdesk = notice;
    await _start(tester, follower, query: 'Nova');
    await _tap(tester, find.text('Follow'));
    expect(find.text('Open Workdesk'), findsNothing);
    expect(find.text('Message AI'), findsNothing);
  });

  testWidgets('Revoked sessions cannot confirm a draft left in the dialog', (tester) async {
    final api = _Fixture(canChat: true);
    await _start(tester, api);
    await _tap(tester, find.text('Message AI'));
    await tester.enterText(find.byType(TextField), 'Unsent sample');
    await _tap(tester, find.byTooltip('Review and send'));
    api.invalidateSession();
    await tester.pumpAndSettle();
    expect(find.text('Your session changed.'), findsOneWidget);
    expect(find.text('Agree and send'), findsNothing);
    await _tap(tester, find.text('Cancel'));
    expect(api.calls.where((c) => c['action'] == 'send'), isEmpty);
    expect(find.text('Unsent sample'), findsNothing);
  });

  testWidgets('The bound directory clears a private notice on its next refresh', (tester) async {
    final api = _Fixture(canChat: true)
      ..includeNova = true
      ..workdesk = notice;
    await _start(tester, api);
    expect(find.text('Open Workdesk'), findsOneWidget);
    api.workdesk = {'pending': 0};
    await tester.pump(const Duration(seconds: 45));
    await tester.pumpAndSettle();
    expect(find.text('Open Workdesk'), findsNothing);
    expect(api.calls.where((c) => c['action'] == 'profiles'), hasLength(2));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('A late history response cannot reveal a previous account', (tester) async {
    final deferred = Completer<SocialMap>();
    final api = _Fixture(canChat: true)..deferredHistory = deferred;
    await _start(tester, api);
    await tester.tap(find.text('Message AI'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(api.calls.last['action'], 'history');
    api.invalidateSession();
    deferred.complete({'messages': [{'role': 'user', 'content': 'Hidden draft'}]});
    await tester.pumpAndSettle();
    expect(find.text('Hidden draft'), findsNothing);
    expect(find.text('Sign in again to continue.'), findsOneWidget);
  });

  testWidgets('Misrouted history and reminders cannot leak across chats', (tester) async {
    final api = _Fixture(canChat: true)
      ..wrongThread = true
      ..workdesk = notice;
    await _start(tester, api);
    await _tap(tester, find.text('Message AI'));
    expect(find.text('Wrong thread'), findsNothing);
    expect(find.text('Open Workdesk'), findsNothing);
    expect(find.textContaining('Could not confirm'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('Following and filters do not unlock chat or owner controls', (tester) async {
    final api = _Fixture();
    await _start(tester, api);
    expect(find.text('KORLIX AI'), findsOneWidget);
    await _tap(tester, find.text('Follow'));
    await _tap(tester, find.text('Following'));
    expect(find.text('Unfollow'), findsOneWidget);
    expect(find.text('Message AI'), findsNothing);
    expect(find.byTooltip('Manage AI chat access'), findsNothing);
    await _tap(tester, find.text('Revenue'));
    expect(find.text('Rici'), findsNothing);
    expect(api.calls.map((call) => call['action']), ['profiles', 'follow']);
  });

  testWidgets('Only a confirmed reply ID is reported, without client transcript', (tester) async {
    final api = _Fixture(canChat: true);
    api.calls.add({'action':'send'});
    await _start(tester, api);
    await _tap(tester, find.text('Message AI'));
    await _tap(tester, find.text('Report reply'));
    await _tap(tester, find.text('Cancel'));
    expect(api.calls.where((a) => a['action']=='report'), isEmpty);
    await _tap(tester, find.text('Report reply'));
    await _tap(tester, find.text('Send report'));
    expect(api.calls.where((a) => a['action']=='report').single, {
      'action':'report', 'agent_id':'tech01', 'consent':true,
      'reply_id':'00000000-1111-4222-8333-444444444444',
    });
    expect(find.text('Reported'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('Consent, server-authorized history and revocation', (tester) async {
    final api = _Fixture(canChat: true);
    await _start(tester, api);
    await _tap(tester, find.text('Message AI'));
    await tester.enterText(find.byType(TextField), 'How do I update the app?');
    await _tap(tester, find.byTooltip('Review and send'));
    expect(find.textContaining('send this message'), findsOneWidget);
    await _tap(tester, find.text('Cancel'));
    expect(api.calls.any((call) => call['action'] == 'send'), isFalse);
    await _tap(tester, find.byTooltip('Review and send'));
    await _tap(tester, find.text('Agree and send'));
    final sent = api.calls.singleWhere((call) => call['action'] == 'send');
    expect(sent['agent_id'], 'tech01');
    expect(sent['consent'], isTrue);
    expect(sent['content'], 'How do I update the app?');
    expect(sent['request_id'], matches(RegExp(r'^[0-9a-f-]{36}$')));
    expect(find.text('Test response'), findsOneWidget);
    api.denied = true;
    await _tap(tester, find.byTooltip('Refresh replies'));
    expect(find.text('Test response'), findsNothing);
    expect(find.textContaining('Access unavailable'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('A pending request refreshes and session changes hide history',
      (tester) async {
    final api = _Fixture(canChat: true)..queued = true;
    await _start(tester, api);
    await _tap(tester, find.text('Message AI'));
    expect(find.textContaining('Awaiting AI reply'), findsOneWidget);
    expect(api.calls.where((c) => c['action'] == 'history'), hasLength(1));
    api.queued = false;
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    expect(api.calls.where((c) => c['action'] == 'history'), hasLength(2));
    expect(find.textContaining('Awaiting AI reply'), findsNothing);
    api.invalidateSession();
    await tester.pumpAndSettle();
    expect(find.text('Sign in again to continue.'), findsOneWidget);
    expect(find.text('How can I help?'), findsNothing);
  });

  testWidgets('An ambiguous timeout keeps the same request UUID', (tester) async {
    final api = _Fixture(canChat: true)..timeout = true;
    await _start(tester, api);
    await _tap(tester, find.text('Message AI'));
    await tester.enterText(find.byType(TextField), 'Retry this exact message.');
    await _tap(tester, find.byTooltip('Review and send'));
    await _tap(tester, find.text('Agree and send'));
    api.timeout = false;
    await _tap(tester, find.byTooltip('Refresh replies'));
    await _tap(tester, find.byTooltip('Review and send'));
    await _tap(tester, find.text('Agree and send'));
    final attempts = api.calls.where((c) => c['action'] == 'send').toList();
    expect(attempts, hasLength(2));
    expect(attempts.first['request_id'], isNotNull);
    expect(attempts.first['request_id'], attempts.last['request_id']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('Exact handle resolution precedes explicit approval and revocation',
      (tester) async {
    final api = _Fixture(owner: true);
    await _start(tester, api);
    await _tap(tester, find.byTooltip('Manage AI chat access'));
    await tester.enterText(find.byType(TextField), '@Test_Member');
    await _tap(tester, find.text('Find member'));
    expect(api.calls.last, {'action': 'resolve', 'handle': 'test_member'});
    expect(api.approved, isFalse);
    await _tap(tester, find.text('Grant access'));
    expect(api.approved, isTrue);
    await _tap(tester, find.text('Revoke'));
    await _tap(tester, find.text('Revoke access'));
    expect(api.approved, isFalse);
    expect(api.calls.where((c) => c['action'] == 'history'), isEmpty);
  });
}
