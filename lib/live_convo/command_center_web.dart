import 'dart:convert';
import 'dart:js_interop';
import 'package:flutter/material.dart';
import 'agent_studio_client.dart';

@JS('korlixCommandCenter')
external _Broker _createBroker(JSString baseUrl, JSFunction session, JSFunction revoked);

extension type _Broker(JSObject _) implements JSObject {
  external JSPromise<JSBoolean> authorize();
  external JSBoolean open();
  external void dispose();
}

class CommandCenterButton extends StatefulWidget {
  const CommandCenterButton({super.key, required this.client});
  final AgentStudioClient client;

  @override
  State<CommandCenterButton> createState() => _CommandCenterButtonState();
}

class _CommandCenterButtonState extends State<CommandCenterButton> {
  _Broker? _broker;
  bool _visible = false;

  @override
  void initState() {
    super.initState();
    _authorize();
  }

  // This synchronous callback stays in the parent. The broker checks it
  // before and after requests and closes on session or device changes.
  JSString _session() {
    if (!mounted || !widget.client.current) return ''.toJS;
    const allowed = {
      'authorization', 'x-korlix-device-id', 'x-korlix-device-label',
      'x-korlix-platform', 'x-korlix-app', 'x-korlix-hub-build',
    };
    final headers = widget.client.headersBuilder();
    return jsonEncode({
      for (final entry in headers.entries)
        if (allowed.contains(entry.key.toLowerCase())) entry.key: entry.value,
    }).toJS;
  }

  void _hide() {
    if (mounted && _visible) setState(() => _visible = false);
  }

  Future<void> _authorize() async {
    try {
      final broker = _createBroker(widget.client.baseUrl.toJS, _session.toJS, _hide.toJS);
      _broker = broker;
      final authorized = (await broker.authorize().toDart).toDart;
      if (mounted && authorized && widget.client.current) {
        setState(() => _visible = true);
      }
    } catch (_) {
      // Missing broker, incompatible backend, or expired session: stay hidden.
      _broker?.dispose();
    }
  }

  @override
  void dispose() {
    _broker?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_visible || !widget.client.current) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: OutlinedButton.icon(
        icon: const Icon(Icons.open_in_new_rounded),
        label: const Text('Agent Command Center'),
        onPressed: () {
          // Keep window.open inside the original browser activation.
          if (_broker?.open().toDart != true) {
            ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(
              content: Text('Check your sign-in and allow pop-ups, then reopen Workflows.'),
            ));
          }
        },
      ),
    );
  }
}
