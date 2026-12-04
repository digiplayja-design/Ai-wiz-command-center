import 'package:ai_wiz_command_center/live_convo/rici_home_call_buttons.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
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
