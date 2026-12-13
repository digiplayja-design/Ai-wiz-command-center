import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:ai_wiz_command_center/funnel_studio/funnel_client.dart';
import 'package:ai_wiz_command_center/funnel_studio/funnel_screen.dart';
import 'package:ai_wiz_command_center/funnel_studio/funnel_templates.dart';

const _copy = {'headline': 'Learn together', 'cta': 'Join us'};
const _variant = {'headline': 'Visit a workshop', 'cta': 'Join us'};
const _metrics = {
  'open_count': 1,
  'total': 1,
  'won': 0,
  'lost': 0,
  'won_value': 0,
  'overdue': 1,
  'new_count': 1,
  'reviewing': 0,
  'qualified': 0,
  'pipeline': 12995,
  'booked': 0,
  'unscheduled': 0,
  'unpriced_wins': 0,
};

class _SalesApi {
  final calls = <http.Request>[];
  bool live = false, ended = false, denied = false;
  Map<String, dynamic>? saved;
  final draft = {
    ...funnelTemplate('consultation'),
    ..._copy,
    'brand': 'Classes',
    'contact_email': 'hello@example.org',
    'privacy_url': 'https://example.org/privacy',
  };
  http.Response response(Map data) => http.Response(
    jsonEncode(data),
    200,
    headers: {'content-type': 'application/json; charset=utf-8'},
  );
  Future<http.Response> send(http.Request req) async {
    calls.add(req);
    final path = req.url.path.replaceFirst('/api/funnels', '');
    if (path == '') {
      return response({
        'funnels': [
          {
            'id': 'f',
            'version': 5,
            'published_version': 4,
            'state': 'published',
            'draft': draft,
            'name': 'Courses',
            'slug': 'courses',
            'url': 'https://example.org/f/courses',
            'lead_count': 1,
            'page_requests': 61,
          },
        ],
        'sales_desk': true,
        'ai_ready': true,
      });
    }
    if (path == '/generate') {
      return response({
        'document': {...draft, 'headline': 'From our meeting'},
      });
    }
    if (path == '/f/sales/events') {
      return response({
        'events': [
          {
            'title': 'Consultation',
            'minutes': 30,
            'url': 'https://example.org/book/classes',
          },
        ],
      });
    }
    if (path == '/f/sales') {
      return response({
        'matched': 1,
        'metrics': _metrics,
        'page_requests': 61,
        'actions': [
          {'filter': 'due', 'text': 'One overdue inquiry'},
        ],
        'rows': [
          {
            'id': 'lead',
            'name': 'Riley Test',
            'status': 'new',
            'is_open': true,
            'priority': 0,
            'source': 'Social',
            'crm': true,
            'suggestion': 'Discuss a workshop',
            'amount_cents': 12995,
            'due_at': '2026-11-01T12:00:00Z',
          },
        ],
        'weekly': [
          {'week': '2026-11-01', 'won': 0, 'n': 1},
        ],
        'milestones': [
          {'milestone': 'demo', 'won': 0, 'n': 1},
        ],
        'sources': [
          {'source': 'Social', 'won_value': 0, 'won': 0, 'leads': 1},
        ],
        'campaigns': [
          {
            'name': 'Open house',
            'platform': 'meta',
            'won_value': 0,
            'won': 0,
            'leads': 1,
            'spend_cents': 1000,
            'report_days': 2,
          },
        ],
      });
    }
    if (path == '/f/sales/leads/lead/review') {
      return response({
        'assessment': 'Requested a demo',
        'question': 'What topic interests you?',
        'next_step': 'Propose a tour',
        'reply': 'Would you like to join a tour?',
      });
    }
    if (path == '/f/sales/leads/lead') {
      if (denied) return http.Response('{"error":"Denied"}', 403);
      if (req.method == 'PUT') saved = jsonDecode(req.body);
      return response({
        'lead': {
          'id': 'lead',
          'name': 'Riley Test',
          'email': 'riley@example.org',
          'message': 'Details about fall classes',
          'inbox_status': saved?['stage'] ?? 'new',
          'inbox_version': saved == null ? 2 : 3,
          'created_at': '2026-11-01T12:00:00Z',
          'answers': [
            {'label': 'Interest', 'value': 'Design'},
          ],
        },
        'deal': saved ?? {'amount_cents': 12995},
        'pending': 1,
        'team': [
          {
            'display_name': 'Jordan',
            'member': 'member',
            'org': 'org',
            'workspace': 'Courses',
            'member_version': 1,
          },
        ],
        'bookings': [
          {
            'id': 'b',
            'title': 'Class tour',
            'state': 'confirmed',
            'starts_at': '2026-12-16T16:00:00Z',
          },
        ],
        'history': [
          {
            'revision': 2,
            'stage': 'new',
            'kind': 'update',
            'amount_cents': 12995,
            'recorded_at': '2026-11-01T12:00:00Z',
          },
        ],
        'suggestion': 'Discuss a workshop',
        'reply': 'Hi Riley, thanks for your interest.',
      });
    }
    if (path.startsWith('/f/sales/tests')) {
      if (path.endsWith('/start')) live = true;
      if (path.endsWith('/stop')) {
        live = false;
        ended = true;
      }
      return response({
        'version': 5,
        'published_version': 4,
        'published': _copy,
        'tests': [
          if (live || ended)
            {
              'id': 'trial',
              'original': _copy,
              'variant': _variant,
              'started_at': '2026-12-09T12:00:00Z',
              'views_a': 20,
              'views_b': 24,
              'leads_a': 5,
              'leads_b': 6,
              'won_a': 0,
              'won_b': 1,
              'ended_at': live ? null : '2026-12-16T12:00:00Z',
            },
        ],
      });
    }
    return http.Response('{"error":"Unexpected call"}', 400);
  }
}

Future<void> _tap(WidgetTester t, String text) async {
  final target = find.text(text).last;
  await t.ensureVisible(target);
  await t.pumpAndSettle();
  await t.tap(target);
  await t.pumpAndSettle();
  expect(t.takeException(), isNull);
}

Finder _field(String label) => find.byWidgetPredicate(
  (w) => w is TextField && w.decoration?.labelText == label,
);
Future<void> _enter(WidgetTester t, String label, String value) async {
  final f = _field(label);
  await t.ensureVisible(f);
  await t.pumpAndSettle();
  await t.enterText(f, value);
  await t.pumpAndSettle();
}

Future<_SalesApi> _start(WidgetTester t, double width) async {
  await t.binding.setSurfaceSize(Size(width, 840));
  addTearDown(() => t.binding.setSurfaceSize(null));
  final api = _SalesApi();
  final client = FunnelClient(
    backendBaseUrl: 'https://example.org',
    headersBuilder: () => {'Authorization': 'session'},
    client: MockClient(api.send),
  );
  await t.pumpWidget(MaterialApp(home: FunnelScreen(client: client)));
  await t.pumpAndSettle();
  return api;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    final root = Platform.environment['KORLIX_FLUTTER_ROOT'];
    if (root != null) {
      for (final f in ['MaterialIcons-Regular.otf', 'Roboto-Regular.ttf']) {
        final file = File('$root/bin/cache/artifacts/material_fonts/$f');
        if (file.existsSync()) {
          await (FontLoader(
                f.startsWith('Material') ? 'MaterialIcons' : 'Roboto',
              )..addFont(
                Future.value(ByteData.sublistView(file.readAsBytesSync())),
              ))
              .load();
        }
      }
    }
  });

  for (final width in [360.0, 1200.0]) {
    testWidgets('Sales and Results work across widths $width', (t) async {
      final api = await _start(t, width);
      await _tap(t, 'Sales desk');
      await _tap(t, 'One overdue inquiry');
      expect(api.calls.last.url.queryParameters['filter'], 'due');
      await _tap(t, 'Open deal');
      expect(find.text('Class tour'), findsOneWidget);
      await _tap(t, 'Class tour');
      await _enter(t, 'Deal value (USD)', '725.10');
      await _tap(t, 'Won');
      await _tap(t, 'Save deal');
      expect(api.saved, isNull);
      await _tap(t, 'Confirm outcome');
      expect(api.saved, containsPair('amount_cents', 72510));
      expect(api.saved, containsPair('version', 2));
      expect(api.saved, containsPair('booking_id', 'b'));
      expect(api.saved, containsPair('confirmed', true));
      await _tap(t, 'Back');
      await _tap(t, 'Results');
      expect(find.text('Weekly performance'), findsOneWidget);
      expect(find.textContaining('Open house'), findsOneWidget);
      expect(api.calls.where((q) => q.method != 'GET').length, 1);
    });
  }
  testWidgets(
    'Compare versions only after confirmation and return winning copy to a private draft',
    (t) async {
      final api = await _start(t, 380);
      await _tap(t, 'Open studio');
      await _tap(t, 'A/B test');
      await _enter(t, 'B headline', _variant['headline']!);
      await _tap(t, 'Review live test');
      expect(api.live, isFalse);
      await _tap(t, 'Start live test');
      expect(api.live, isTrue);
      expect(
        jsonDecode(api.calls.last.body),
        containsPair('published_version', 4),
      );
      await _tap(t, 'End A/B test');
      await _tap(t, 'End test');
      expect(api.ended, isTrue);
      await _tap(t, 'Use B in draft');
      await _tap(t, 'Use in draft');
      expect(find.text('UNSAVED EDITS'), findsOneWidget);
      expect(find.text(_variant['headline']!), findsWidgets);
      expect(api.calls.where((q) => q.url.path.endsWith('/publish')), isEmpty);
    },
  );
  testWidgets('2MEETU and approved meeting notes only change the draft', (
    t,
  ) async {
    final api = await _start(t, 390);
    await _tap(t, 'Open studio');
    await _tap(t, 'Choose from 2MEETU');
    await _tap(t, 'Consultation · 30 min');
    expect(find.text('https://example.org/book/classes'), findsWidgets);
    await _tap(t, 'Meeting to funnel');
    await _enter(t, 'Approved meeting notes', 'Offer a tour on Friday.');
    await _tap(t, 'Generate draft');
    expect(find.text('From our meeting'), findsWidgets);
    expect(find.text('https://example.org/book/classes'), findsWidgets);
    expect(api.calls.last.body, contains('Offer a tour on Friday.'));
    expect(api.calls.last.body, contains('Classes'));
    expect(api.calls.where((q) => q.method != 'GET').length, 1);
    await t.pump(const Duration(seconds: 2));
  });
  testWidgets('Expired access clears private sales details and the editor', (
    t,
  ) async {
    final api = await _start(t, 390);
    await _tap(t, 'Sales desk');
    api.denied = true;
    await _tap(t, 'Open deal');
    expect(find.text('Enterprise access required'), findsOneWidget);
    expect(find.text('Riley Test'), findsNothing);
  });
  testWidgets('NOVA sees an approved summary and only suggests changes', (
    t,
  ) async {
    final api = await _start(t, 360);
    await _tap(t, 'Sales desk');
    await _tap(t, 'Open deal');
    await _tap(t, 'NOVA sales coach');
    await _enter(t, 'Approved deal summary', 'Asked about a demo');
    await _tap(t, 'Review summary');
    expect(api.calls.where((q) => q.method == 'POST'), isEmpty);
    await _tap(t, 'Ask NOVA');
    expect(jsonDecode(api.calls.last.body), {
      'summary': 'Asked about a demo',
      'version': 2,
      'confirmed': true,
    });
    expect(find.text('Requested a demo'), findsOneWidget);
    await _tap(t, 'Use next step');
    expect(api.saved, isNull);
    await _tap(t, 'Save deal');
    expect(api.saved?['next_step'], 'Propose a tour');
  });
}
