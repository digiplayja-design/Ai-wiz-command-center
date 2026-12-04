import 'package:ai_wiz_command_center/live_convo/rici_home_call_buttons.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('Video balance shows exact remaining time including the last partial minute', () {
    expect(formatVideoSeconds(60), '1 video min left');
    expect(formatVideoSeconds(360), '6 video min left');
    expect(formatVideoSeconds(900), '15 video min left');
    expect(formatVideoSeconds(73), '1 min 13 sec left');
    expect(formatVideoSeconds(41), '41 sec left');
    expect(formatVideoSeconds(0), '0 video min left');
  });

  test('Video balance follows the verified unlimited grant', () {
    expect(formatVideoBalance({'unlimited': true, 'remainingSeconds': 180}), 'Unlimited');
    expect(formatVideoBalance({'unlimited': true, 'busy': true}), 'Unlimited · Call in progress');
    expect(formatVideoBalance({'unlimited': false, 'remainingSeconds': 0}), '0 video min left');
    expect(formatVideoBalance({'remainingSeconds': 180}), '3 video min left');
  });

  testWidgets('Home shows the camera notice and routes one tap to the selected call', (tester) async {
    final calls = <String>[];
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: SingleChildScrollView(
      child: RiciHomeCallButtons(onVideo: () => calls.add('video'), onAudio: () => calls.add('audio')),
    ))));
    final notice = find.textContaining('front camera and microphone');
    final video = find.text('Video Call\nwith Rici');
    final audio = find.text('Live Convo Audio');
    expect(tester.getCenter(notice).dy, lessThan(tester.getCenter(video).dy));
    expect(tester.getCenter(video).dy, lessThan(tester.getCenter(audio).dy));
    expect(calls, isEmpty);
    await tester.tap(video);
    await tester.tap(audio);
    expect(calls, ['video', 'audio']);
  });
}
