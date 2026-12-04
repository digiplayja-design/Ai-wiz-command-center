import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class RiciAvatarBeta extends StatefulWidget {
  const RiciAvatarBeta({super.key, required this.headers, required this.sessionChanges, required this.sameAccount});
  final Map<String, String> headers;
  final Listenable? sessionChanges;
  final bool Function() sameAccount;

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
        : UiKitView(viewType: 'korlix/rici-avatar-beta',
            creationParams: widget.headers, creationParamsCodec: const StandardMessageCodec())),
  );
}
