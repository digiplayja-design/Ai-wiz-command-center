import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:video_player/video_player.dart';
import 'package:video_player_platform_interface/video_player_platform_interface.dart';
import 'package:ai_wiz_command_center/auth/korlix_holiday_signin.dart';
import 'package:ai_wiz_command_center/main.dart' as app;
import 'character_intro_playback_test.dart' show IntroVideoPlatform;

class HolidayVideo extends IntroVideoPlatform {
  @override
  Future<void> setLooping(int id, bool looping) async {}
}

void main() {
  testWidgets(
    'December sign-in owns the soundtrack, stops when covered, and releases the player on signup',
    (t) async {
      SharedPreferences.setMockInitialValues({});

      final old = VideoPlayerPlatform.instance, video = HolidayVideo();
      VideoPlayerPlatform.instance = video;
      addTearDown(() {
        VideoPlayerPlatform.instance = old;
      });
      await t.pumpWidget(
        MaterialApp(
          home: app.AuthScreen(
            showWelcome: true,
            seasonalDate: DateTime(2026, 12, 5),
            onSignedIn: (_) async {},
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.byType(KorlixHolidaySignIn), findsOneWidget);
      expect(video.playing[1], true);
      final nav = Navigator.of(t.element(find.byType(KorlixHolidaySignIn)));
      nav.push(
        MaterialPageRoute<void>(
          builder: (_) => const Scaffold(body: Text('Other screen')),
        ),
      );
      await t.pumpAndSettle();
      expect(video.playing[1], false);
      nav.pop();
      await t.pumpAndSettle();
      expect(video.playing[1], true);
      await t.tap(find.byKey(const Key('holiday-music')));
      await t.pumpAndSettle();
      expect(video.volumes[1], 0);
      final signUp = find.text('New here? Create account');
      await t.ensureVisible(signUp);
      await t.tap(signUp);
      await t.pumpAndSettle();
      expect(find.byType(KorlixHolidaySignIn), findsNothing);
      expect(find.text('Choose your plan'), findsOneWidget);
      expect(video.playing[1], false);
      await t.pumpWidget(const SizedBox());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.iOS),
  );
  testWidgets(
    'reduced motion shows a still and November uses the regular sign-in',
    (t) async {
      SharedPreferences.setMockInitialValues({});
      final old = VideoPlayerPlatform.instance;
      VideoPlayerPlatform.instance = HolidayVideo();
      addTearDown(() {
        VideoPlayerPlatform.instance = old;
      });
      await t.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(disableAnimations: true),
            child: child!,
          ),
          home: app.AuthScreen(
            seasonalDate: DateTime(2026, 12, 5),
            onSignedIn: (_) async {},
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.byType(KorlixHolidaySignIn), findsOneWidget);
      expect(find.byType(VideoPlayer), findsNothing);
      await t.pumpWidget(
        MaterialApp(
          home: app.AuthScreen(
            seasonalDate: DateTime(2026, 11, 5),
            onSignedIn: (_) async {},
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.byType(KorlixHolidaySignIn), findsNothing);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.android),
  );
}
