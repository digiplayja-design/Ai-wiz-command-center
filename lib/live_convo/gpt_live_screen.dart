import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' as rtc;
import 'package:http/http.dart' as http;

/// The server owns the allowance. Report cumulative counts, never audio or text.
class GptLiveMeter {
  static const engine = 'gpt-live-1.1';
  final String id;
  final int maxSeconds;
  final int? maxResponses;
  int responses = 0, input = 0, output = 0;
  bool _speaking = false;
  final _completed = <String>{};
  GptLiveMeter._(this.id, this.maxSeconds, this.maxResponses);

  static GptLiveMeter? fromResponse(http.Response r) {
    final h = r.headers;
    final id = h['x-korlix-live-convo-session-id'];
    final cap = int.tryParse(h['x-korlix-live-convo-max-seconds'] ?? '');
    if (r.statusCode != 200 ||
        id == null ||
        id.isEmpty ||
        cap == null ||
        cap <= 0 ||
        h['x-korlix-voice-engine'] != engine ||
        !r.body.startsWith('v=0')) {
      return null;
    }
    return GptLiveMeter._(
      id,
      cap,
      int.tryParse(h['x-korlix-live-convo-max-responses'] ?? ''),
    );
  }

  void observe(Map event) {
    if (event['type'] == 'session.input_transcript.delta') _speaking = false;
    if (event['type'] == 'session.output_transcript.delta' && !_speaking) {
      responses++;
      _speaking = true;
    }
    final nested = event['event'];
    if (event['type'] != 'response.event' ||
        nested is! Map ||
        nested['type'] != 'response.completed') {
      return;
    }
    final r = nested['response'];
    if (r is! Map ||
        r['usage'] is! Map ||
        r['id'] is! String ||
        !_completed.add(r['id'])) {
      return;
    }
    input += int.tryParse('${r['usage']['input_tokens']}') ?? 0;
    output += int.tryParse('${r['usage']['output_tokens']}') ?? 0;
  }

  bool expired(int elapsed) =>
      elapsed >= maxSeconds ||
      (maxResponses != null && maxResponses! > 0 && responses >= maxResponses!);

  Map<String, dynamic> report(int elapsed, {String? reason}) => {
    'voiceEngine': engine,
    'sessionId': id,
    'durationSeconds': elapsed.clamp(0, maxSeconds),
    'responseCount': responses,
    'inputTokens': input,
    'outputTokens': output,
    'totalTokens': input + output,
    'ended': reason != null,
    'endReason': ?reason,
  };
}

class GptLiveScreen extends StatefulWidget {
  const GptLiveScreen({
    super.key,
    required this.connect,
    required this.report,
    required this.accountChanges,
    required this.sameAccount,
  });
  final Future<http.Response> Function(String offer) connect;
  final Future<http.Response> Function(Map<String, dynamic> body) report;
  final Listenable accountChanges;
  final bool Function() sameAccount;
  @override
  State<GptLiveScreen> createState() => _GptLiveScreenState();
}

class _GptLiveScreenState extends State<GptLiveScreen>
    with WidgetsBindingObserver {
  _LiveCall? call;
  bool muted = false;
  String status = 'Ready to talk';
  void _account() {
    if (!widget.sameAccount()) {
      unawaited(call?.end('account_changed'));
      if (mounted) {
        setState(
          () => status = 'Account changed. Reopen GPT-Live to continue.',
        );
      }
    }
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.accountChanges.addListener(_account);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.detached ||
        state == AppLifecycleState.hidden) {
      unawaited(call?.end('background'));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.accountChanges.removeListener(_account);
    unawaited(call?.end('closed'));
    super.dispose();
  }

  void _start() {
    if (call != null || !widget.sameAccount()) return;
    setState(() {
      muted = false;
      status = 'Connecting…';
      call = _LiveCall(widget, (message, done) {
        if (!mounted) return;
        setState(() {
          status = message;
          if (done) call = null;
        });
      });
    });
    unawaited(call!.open());
  }

  @override
  Widget build(BuildContext context) {
    final active = call;
    final seconds = active?.elapsed ?? 0;
    final time =
        '${seconds ~/ 60}:${(seconds % 60).toString().padLeft(2, "0")}';
    return Scaffold(
      backgroundColor: const Color(0xff101824),
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        foregroundColor: Colors.white,
        title: const Text('GPT-Live 1.1'),
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(28),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 400),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (kIsWeb && active?.renderer != null)
                    SizedBox(
                      width: 1,
                      height: 1,
                      child: rtc.RTCVideoView(active!.renderer!),
                    ),
                  Container(
                    width: 132,
                    height: 132,
                    alignment: Alignment.center,
                    decoration: const BoxDecoration(
                      shape: BoxShape.circle,
                      gradient: RadialGradient(
                        center: Alignment(-.42, -.5),
                        radius: 1.2,
                        colors: [
                          Color(0xffeffffc),
                          Color(0xff8edcd4),
                          Color(0xff3c729b),
                          Color(0xff142a49),
                        ],
                      ),
                    ),
                    child: Icon(
                      muted && active != null
                          ? Icons.mic_off
                          : Icons.graphic_eq_rounded,
                      size: 58,
                      color: const Color(0xff10283c),
                    ),
                  ),
                  const SizedBox(height: 24),
                  const Text(
                    'Talk with Rici',
                    style: TextStyle(
                      color: Colors.white,
                      fontSize: 30,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    status,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      color: Color(0xffa5ece6),
                      fontSize: 18,
                    ),
                  ),
                  const SizedBox(height: 18),
                  if (active?.meter != null)
                    Text(
                      '$time / ${active!.meter!.maxSeconds ~/ 60}:${(active.meter!.maxSeconds % 60).toString().padLeft(2, "0")}',
                      style: const TextStyle(color: Colors.white, fontSize: 24),
                    ),
                  const SizedBox(height: 14),
                  const Text(
                    'Speak while Rici is talking. This call uses your voice allowance and ends when you leave the app. For saved memories and actions, use Live Conversation.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 16,
                      height: 1.45,
                      color: Color(0xffc3cfdd),
                    ),
                  ),
                  const SizedBox(height: 28),
                  if (active == null)
                    FilledButton.icon(
                      onPressed: widget.sameAccount() ? _start : null,
                      icon: const Icon(Icons.call),
                      label: const Text('Start GPT-Live'),
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xffa5ece6),
                        foregroundColor: const Color(0xff10283c),
                        minimumSize: const Size(200, 52),
                      ),
                    )
                  else
                    Wrap(
                      spacing: 14,
                      runSpacing: 10,
                      alignment: WrapAlignment.center,
                      children: [
                        if (active.ready && !active.ending)
                          OutlinedButton.icon(
                            onPressed: () {
                              setState(() {
                                muted = !muted;
                                active.mic(!muted);
                              });
                            },
                            style: OutlinedButton.styleFrom(
                              foregroundColor: Colors.white,
                              minimumSize: const Size(110, 48),
                            ),
                            icon: Icon(muted ? Icons.mic : Icons.mic_off),
                            label: Text(muted ? 'Unmute' : 'Mute'),
                          ),
                        FilledButton.icon(
                          onPressed: active.ending
                              ? null
                              : () => active.end('user_end'),
                          icon: const Icon(Icons.call_end),
                          label: const Text('End call'),
                          style: FilledButton.styleFrom(
                            backgroundColor: const Color(0xffb83147),
                            minimumSize: const Size(130, 48),
                          ),
                        ),
                      ],
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// One object per attempt keeps late SDP or channel callbacks away from the next call.
class _LiveCall {
  _LiveCall(this.config, this.update);
  final GptLiveScreen config;
  final void Function(String, bool) update;
  final watch = Stopwatch();
  final closed = Completer<void>();
  rtc.RTCPeerConnection? peer;
  rtc.RTCDataChannel? channel;
  rtc.RTCVideoRenderer? renderer;
  rtc.MediaStream? stream;
  GptLiveMeter? meter;
  bool ready = false, ending = false;
  int get elapsed => watch.elapsed.inSeconds;
  Timer? ticker, startup;
  Future<bool>? pending;
  bool get current => !ending && config.sameAccount();
  void mic(bool enabled) {
    for (final track in stream?.getAudioTracks() ?? <rtc.MediaStreamTrack>[]) {
      track.enabled = enabled;
    }
  }

  Future<void> _release(rtc.MediaStream media) async {
    for (final track in media.getTracks()) {
      await _try(track.stop);
    }
    await _try(media.dispose);
  }

  Future<void> _try(Future<void> Function() action) async {
    try {
      await action().timeout(const Duration(seconds: 2));
    } catch (_) {}
  }

  Future<void> open() async {
    try {
      final audio = await rtc.navigator.mediaDevices.getUserMedia({
        'audio': {
          'echoCancellation': true,
          'noiseSuppression': true,
          'autoGainControl': true,
        },
        'video': false,
      });
      if (!current) {
        await _release(audio);
        return;
      }
      stream = audio;
      if (audio.getAudioTracks().isEmpty) return await end('mic');
      mic(false);
      startup = Timer(const Duration(seconds: 55), () => end('connection'));
      final out = rtc.RTCVideoRenderer();
      await out.initialize();
      if (!current) {
        await out.dispose();
        return;
      }
      renderer = out;
      final pc = await rtc.createPeerConnection({
        'sdpSemantics': 'unified-plan',
      });
      if (!current) {
        await pc.close();
        await pc.dispose();
        return;
      }
      peer = pc;
      final ice = Completer<void>();
      pc.onIceGatheringState = (state) {
        if (state == rtc.RTCIceGatheringState.RTCIceGatheringStateComplete &&
            !ice.isCompleted) {
          ice.complete();
        }
      };
      pc.onConnectionState = (state) {
        if (current &&
            (state == rtc.RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
                state ==
                    rtc.RTCPeerConnectionState.RTCPeerConnectionStateClosed)) {
          unawaited(end('connection'));
        }
      };
      pc.onTrack = (event) {
        if (current && event.streams.isNotEmpty) {
          out.srcObject = event.streams.first;
        }
      };
      for (final track in audio.getAudioTracks()) {
        await pc.addTrack(track, audio);
      }
      if (!current) return;
      final dc = await pc.createDataChannel(
        'oai-events',
        rtc.RTCDataChannelInit(),
      );
      if (!current) {
        await dc.close();
        return;
      }
      channel = dc;
      dc.onMessage = (message) {
        if (!message.isBinary) _event(message.text);
      };
      dc.onDataChannelState = (state) {
        if (current && state == rtc.RTCDataChannelState.RTCDataChannelClosed) {
          unawaited(end('connection'));
        }
      };
      await pc.setLocalDescription(await pc.createOffer());
      await ice.future.timeout(const Duration(seconds: 6), onTimeout: () {});
      if (!current) return;
      final offer = (await pc.getLocalDescription())?.sdp;
      if (!current) return;
      if (offer == null) return await end('connection');
      final answer = await config
          .connect(offer)
          .timeout(const Duration(seconds: 40));
      final binding = GptLiveMeter.fromResponse(answer);
      if (!current) {
        if (binding != null) await _post(binding, 'cancelled');
        return;
      }
      if (binding == null) {
        return await end(
          [402, 429].contains(answer.statusCode) ? 'limit' : 'unavailable',
        );
      }
      meter = binding;
      watch.start();
      startup?.cancel();
      startup = Timer(const Duration(seconds: 15), () => end('connection'));
      ticker = Timer.periodic(const Duration(seconds: 1), (timer) {
        if (!current) return;
        if (binding.expired(elapsed)) {
          unawaited(end('limit'));
          return;
        }
        if (timer.tick % 12 == 0 && pending == null) {
          unawaited(_heartbeat(binding));
        }
        if (ready) update('Connected', false);
      });
      if (!kIsWeb) {
        if (defaultTargetPlatform == TargetPlatform.iOS) {
          await _try(rtc.Helper.ensureAudioSession);
        }
        await _try(rtc.Helper.setSpeakerphoneOnButPreferBluetooth);
      }
      if (current) {
        await pc.setRemoteDescription(
          rtc.RTCSessionDescription(answer.body, 'answer'),
        );
      }
    } catch (_) {
      await end(stream == null ? 'mic' : 'connection');
    }
  }

  void _event(String message) {
    try {
      final e = jsonDecode(message);
      if (e is! Map) return;
      if (e['type'] == 'session.closed') {
        if (!closed.isCompleted) closed.complete();
        if (current) unawaited(end('provider_closed'));
        return;
      }
      meter?.observe(e);
      if (!current) return;
      if (e['type'] == 'session.started' && !ready && meter != null) {
        startup?.cancel();
        ready = true;
        mic(true);
        update('Connected', false);
      } else if (e['type'] == 'error') {
        unawaited(end('connection'));
      }
    } catch (_) {
      unawaited(end('connection'));
    }
  }

  Future<bool> _post(GptLiveMeter binding, String? reason) async {
    if (!config.sameAccount()) return false;
    try {
      final r = await config
          .report(binding.report(elapsed, reason: reason))
          .timeout(const Duration(seconds: 6));
      final data = jsonDecode(r.body);
      // A settled paid session is returned as limitReached by the minute ledger.
      if (reason != null &&
          r.statusCode == 429 &&
          data is Map &&
          data['limitReached'] == true &&
          data['usage'] is Map &&
          data['usage']['sessionId'] == binding.id) {
        return true;
      }
      if (r.statusCode != 200) return false;
      return data is Map &&
          data['ok'] == true &&
          data['allowed'] != false &&
          data['limitReached'] != true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _heartbeat(GptLiveMeter binding) async {
    final next = _post(binding, null);
    pending = next;
    final ok = await next;
    pending = null;
    if (!ok && current) await end('meter');
  }

  Future<void> end(String reason) async {
    if (ending) return;
    ending = true;
    ticker?.cancel();
    startup?.cancel();
    watch.stop();
    update('Ending call…', false);
    try {
      mic(false);
      renderer?.srcObject = null;
    } catch (_) {}
    final dc = channel;
    if (dc != null &&
        !closed.isCompleted &&
        dc.state == rtc.RTCDataChannelState.RTCDataChannelOpen) {
      await _try(() async {
        await dc.send(rtc.RTCDataChannelMessage('{"type":"session.close"}'));
        await closed.future;
      });
    }
    if (dc != null) await _try(dc.close);
    if (peer != null) await _try(peer!.close);
    if (stream != null) await _release(stream!);
    if (peer != null) await _try(peer!.dispose);
    if (renderer != null) await _try(renderer!.dispose);
    await pending;
    final binding = meter;
    final settled = binding == null || await _post(binding, reason);
    update(
      !settled
          ? 'Call stopped. Your minute balance may take a moment to update.'
          : switch (reason) {
              'limit' => 'Voice limit reached. Check your minutes.',
              'mic' => 'Allow microphone access to talk with Rici.',
              'unavailable' =>
                'GPT-Live is unavailable. Try Live Conversation.',
              'meter' => 'Could not verify your minutes. Call stopped.',
              'connection' => 'Connection interrupted. Try again.',
              _ => 'Call ended',
            },
      true,
    );
  }
}
