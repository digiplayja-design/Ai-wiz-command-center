import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import '../privacy/korlix_third_party_ai_consent.dart';
import 'package:flutter/services.dart';

class RiciAvatarBeta extends StatefulWidget {
  const RiciAvatarBeta({super.key, required this.headers, required this.sessionChanges, required this.sameAccount});
  final Map<String, String> headers;
  final Listenable? sessionChanges;
  final bool Function() sameAccount;

  static String principal(Map<String, String> headers) {
    String header = '';
    try {
      for (final entry in headers.entries) {
        if (entry.key.toLowerCase() == 'authorization') header = entry.value.trim();
      }
      final payload = header.split(' ').last.split('.')[1];
      final claims = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(payload))));
      final scope = [claims['iss'], claims['sub'], claims['session_id']];
      if (scope.every((value) => value is String && value.isNotEmpty)) return jsonEncode(scope);
    } catch (_) { /* Fail closed; never log authentication material. */ }
    // UI binding only; the backend still verifies all authentication.
    return header;
  }

  static bool get available => !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.iOS || defaultTargetPlatform == TargetPlatform.android);

  static const notice = 'Video Call turns on your front camera and microphone. '
      'OpenAI receives your voice and camera snapshots. Anam animates Rici from her reply audio. '
      'You can mute or switch your camera off anytime. Only connected video time uses your monthly video minutes.';

  static Future<void> open(BuildContext context, {required Map<String, String> headers,
      required Listenable? sessionChanges, required bool Function() sameAccount}) async {
    if (!available || !sameAccount()) return;
    final accepted = await ensureKorlixThirdPartyAiConsent(
      context: context, featureName: 'Video Call with Rici',
      providers: const {KorlixThirdPartyAiProvider.openAi, KorlixThirdPartyAiProvider.anam},
      dataCategories: const {KorlixThirdPartyAiDataCategory.voiceAudioAndTranscripts,
        KorlixThirdPartyAiDataCategory.imagesAndPhotos, KorlixThirdPartyAiDataCategory.agentTrainingAndMemory},
    );
    if (!accepted || !context.mounted || !sameAccount()) return;
    await Navigator.of(context).push<void>(MaterialPageRoute(builder: (_) =>
      RiciAvatarBeta(headers: headers, sessionChanges: sessionChanges, sameAccount: sameAccount)));
  }

  @override
  State<RiciAvatarBeta> createState() => _RiciAvatarBetaState();
}

class _RiciAvatarBetaState extends State<RiciAvatarBeta> {
  bool signedOut = false;
  @override
  void initState() {
    super.initState();
    signedOut = !widget.sameAccount();
    widget.sessionChanges?.addListener(checkAccount);
  }

  void checkAccount() {
    if (!signedOut && !widget.sameAccount()) setState(() => signedOut = true);
  }

  @override
  void dispose() {
    widget.sessionChanges?.removeListener(checkAccount);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Talk with Rici')),
    body: SafeArea(child: signedOut
        ? const Center(child: Text('Your Korlix sign-in changed. Close the call to continue.'))
        : defaultTargetPlatform == TargetPlatform.android
            ? AndroidView(viewType: 'korlix/rici-avatar-beta', creationParams: widget.headers,
                creationParamsCodec: const StandardMessageCodec())
            : UiKitView(viewType: 'korlix/rici-avatar-beta',
            creationParams: widget.headers, creationParamsCodec: const StandardMessageCodec())),
  );
}
