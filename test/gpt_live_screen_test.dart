import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import 'package:ai_wiz_command_center/live_convo/gpt_live_screen.dart';

void main() {
  const headers = {
    'x-korlix-live-convo-session-id': 'owned-session',
    'x-korlix-live-convo-max-seconds': '47',
    'x-korlix-live-convo-max-responses': '3',
    'x-korlix-voice-engine': 'gpt-live-1.1',
  };
  http.Response answer([Map<String, String> patch = const {}]) =>
      http.Response('v=0\r\n', 200, headers: {...headers, ...patch});
  test(
    'only a verified Live answer with a session and allowance can open the microphone',
    () {
      for (final field in headers.keys.where(
        (key) => !key.endsWith('responses'),
      )) {
        expect(GptLiveMeter.fromResponse(answer({field: ''})), isNull);
      }
      expect(
        GptLiveMeter.fromResponse(
          answer({'x-korlix-live-convo-max-seconds': '0'}),
        ),
        isNull,
      );
      expect(
        GptLiveMeter.fromResponse(http.Response('v=0', 403, headers: headers)),
        isNull,
      );
      expect(
        GptLiveMeter.fromResponse(
          http.Response('wrong', 200, headers: headers),
        ),
        isNull,
      );
    },
  );
  test(
    'time cap, interruption, cumulative usage and duplicate delegation results',
    () {
      final meter = GptLiveMeter.fromResponse(answer())!;
      for (final speaker in ['output', 'output', 'input', 'input', 'output']) {
        meter.observe({
          'type': 'session.${speaker}_transcript.delta',
          'delta': 'Private speech',
        });
      }
      for (var i = 0; i < 2; i++) {
        meter.observe({
          'type': 'response.event',
          'event': {
            'type': 'response.completed',
            'response': {
              'id': 'r1',
              'usage': {'input_tokens': 8, 'output_tokens': 9},
            },
          },
        });
      }
      expect(meter.expired(46), false);
      expect(meter.expired(47), true);
      expect(meter.report(20)['ended'], false);
      expect(meter.report(50, reason: 'user_end'), {
        'sessionId': 'owned-session',
        'voiceEngine': 'gpt-live-1.1',
        'responseCount': 2,
        'inputTokens': 8,
        'outputTokens': 9,
        'totalTokens': 17,
        'durationSeconds': 47,
        'ended': true,
        'endReason': 'user_end',
      });
      meter.observe({'type': 'session.input_transcript.delta'});
      meter.observe({'type': 'session.output_transcript.delta'});
      expect(meter.expired(24), true);
    },
  );
  testWidgets('a small display opens idle and disables calling on sign out', (
    tester,
  ) async {
    final user = ValueNotifier<bool>(true);
    addTearDown(user.dispose);
    tester.view.physicalSize = const Size(320, 540);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: GptLiveScreen(
          accountChanges: user,
          sameAccount: () => user.value,
          connect: (_) async => throw StateError('unexpected call'),
          report: (_) async => throw StateError('unexpected report'),
        ),
      ),
    );
    expect(find.text('Start GPT-Live'), findsOneWidget);
    expect(find.text('Ready to talk'), findsOneWidget);
    user.value = false;
    await tester.pump();
    expect(
      tester.widget<FilledButton>(find.bySubtype<FilledButton>()).onPressed,
      isNull,
    );
    expect(find.textContaining('Account changed'), findsOneWidget);
  });
}
