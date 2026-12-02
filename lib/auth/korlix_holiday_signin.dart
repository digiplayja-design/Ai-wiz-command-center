import 'dart:async';

import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

import '../sounds/korlix_sound_service.dart';

const holidayPaper = Color(0xfffffaf5);
const holidayInk = Color(0xff471d28);
const holidayRed = Color(0xffae1233);
const _assets = 'assets/holiday_signin';

/// Owns the bundled music and motion only while the credential screen is visible.
class KorlixHolidaySignIn extends StatefulWidget {
  const KorlixHolidaySignIn({super.key, required this.child});
  final Widget child;

  @override
  State<KorlixHolidaySignIn> createState() => _KorlixHolidaySignInState();
}

class _KorlixHolidaySignInState extends State<KorlixHolidaySignIn>
    with WidgetsBindingObserver {
  late final _player = VideoPlayerController.asset(
    '$_assets/village.mp4',
    videoPlayerOptions: VideoPlayerOptions(mixWithOthers: true),
  );
  bool _ready = false, _muted = false, _foreground = true;
  bool _current = true, _reduceMotion = false, _closed = false;
  Future<void> _pending = Future<void>.value();
  int _revision = 0;

  @override
  void initState() {
    super.initState();
    final state = WidgetsBinding.instance.lifecycleState;
    _foreground = state == null || state == AppLifecycleState.resumed;
    WidgetsBinding.instance.addObserver(this);
    kKorlixSounds.addListener(_soundChanged);
    unawaited(_open());
  }

  Future<void> _open() async {
    try {
      await Future.wait([_player.initialize(), kKorlixSounds.restore()]);
      if (_closed) return;
      await _player.setLooping(true);
      if (_closed) return;
      setState(() => _ready = true);
      _syncPlayback();
    } catch (_) {
      // The poster and the complete sign-in form also work without media codecs.
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _current =
        ModalRoute.isCurrentOf(context) != false &&
        TickerMode.valuesOf(context).enabled;
    _reduceMotion = MediaQuery.disableAnimationsOf(context);
    _syncPlayback();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _syncPlayback();
  }

  void _soundChanged() {
    if (_closed) return;
    setState(() {});
    _syncPlayback();
  }

  bool get _audible => !_muted && kKorlixSounds.canPlayWelcome;

  void _syncPlayback() {
    if (!_ready || _closed) return;
    final revision = ++_revision;
    _pending = _pending
        .then((_) async {
          if (_closed || revision != _revision) return;
          final visible = _current && _foreground;
          final volume = visible && _audible
              ? kKorlixSounds.settings.volume
              : 0.0;
          if (_player.value.volume != volume) await _player.setVolume(volume);
          if (_closed || revision != _revision) return;
          final play = visible && (!_reduceMotion || volume > 0);
          if (play && !_player.value.isPlaying) await _player.play();
          if (!play && _player.value.isPlaying) await _player.pause();
        })
        .catchError((Object _) {});
  }

  @override
  void dispose() {
    _closed = true;
    WidgetsBinding.instance.removeObserver(this);
    kKorlixSounds.removeListener(_soundChanged);
    unawaited(_release());
    super.dispose();
  }

  Future<void> _release() async {
    try {
      if (_ready) await _player.pause();
    } catch (_) {
      // A native surface may already be detached after an interruption.
    } finally {
      try {
        await _player.dispose();
      } on Exception {
        // Disposal is also allowed after a failed media initialization.
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    final height = (media.size.height * .43).clamp(220.0, 395.0).toDouble();
    return Scaffold(
      backgroundColor: holidayPaper,
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: SingleChildScrollView(
            key: const Key('holiday-signin-scroll'),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SizedBox(
                  height: height,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      ExcludeSemantics(
                        child: IgnorePointer(
                          child: Image.asset(
                            '$_assets/village.jpg',
                            fit: BoxFit.fill,
                          ),
                        ),
                      ),
                      if (_ready && !_reduceMotion)
                        ExcludeSemantics(
                          child: IgnorePointer(child: VideoPlayer(_player)),
                        ),
                      Align(
                        alignment: Alignment.topCenter,
                        child: SafeArea(
                          bottom: false,
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(24, 12, 22, 0),
                            child: Row(
                              children: [
                                Image.asset(
                                  '$_assets/mark.png',
                                  height: 34,
                                  width: 29,
                                  excludeFromSemantics: true,
                                ),
                                const SizedBox(width: 10),
                                const Expanded(
                                  child: Text(
                                    'KORLIX AI',
                                    style: TextStyle(
                                      color: Colors.white,
                                      fontWeight: FontWeight.w700,
                                      fontSize: 19,
                                      letterSpacing: 2,
                                    ),
                                  ),
                                ),
                                IconButton.outlined(
                                  key: const Key('holiday-music'),
                                  tooltip:
                                      _ready && kKorlixSounds.canPlayWelcome
                                      ? (_muted
                                            ? 'Play holiday music'
                                            : 'Mute holiday music')
                                      : 'Holiday music is off',
                                  style: IconButton.styleFrom(
                                    foregroundColor: Colors.white,
                                    disabledForegroundColor: Colors.white70,
                                    side: const BorderSide(
                                      color: Colors.white60,
                                    ),
                                  ),
                                  onPressed:
                                      !_ready || !kKorlixSounds.canPlayWelcome
                                      ? null
                                      : () {
                                          setState(() => _muted = !_muted);
                                          _syncPlayback();
                                        },
                                  icon: Icon(
                                    _ready && _audible
                                        ? Icons.volume_up_outlined
                                        : Icons.volume_off_outlined,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                SafeArea(
                  top: false,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(28, 19, 28, 24),
                    child: widget.child,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class KorlixHolidayHeading extends StatelessWidget {
  const KorlixHolidayHeading({super.key});
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Semantics(
        header: true,
        child: Text.rich(
          TextSpan(
            text: 'Welcome ',
            children: [
              TextSpan(
                text: 'back.',
                style: const TextStyle(
                  color: holidayRed,
                  fontStyle: FontStyle.italic,
                ),
              ),
            ],
          ),
          style: const TextStyle(
            fontFamily: 'KorlixHolidayTitle',
            color: holidayInk,
            fontSize: 50,
            height: 1.06,
            letterSpacing: -1.5,
          ),
        ),
      ),
      const SizedBox(height: 6),
      const Text(
        'Sign in to your Korlix AI account.',
        style: TextStyle(color: Color(0xff705961), fontSize: 14),
      ),
    ],
  );
}
