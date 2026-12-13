import 'package:flutter/material.dart';
import 'package:file_picker/file_picker.dart';
import 'package:speech_to_text/speech_to_text.dart';
import 'app_studio_client.dart';

const buildChoices = <String, (String, IconData, String)>{
  'quick': (
    'Quick Build',
    Icons.bolt_rounded,
    'Try a local prototype with sample data.',
  ),
  'professional': (
    'Professional Build',
    Icons.layers_outlined,
    'Add a private database, connections and a mobile kit. Test and repair once.',
  ),
  'autonomous': (
    'Autonomous Build',
    Icons.auto_awesome_outlined,
    'Let Rici work in the background for up to 24 hours, with two repair attempts and a mobile kit.',
  ),
};

class StudioBuilder extends StatelessWidget {
  const StudioBuilder({
    super.key,
    required this.mode,
    required this.reference,
    required this.onMode,
    required this.onReference,
    required this.onVoice,
    required this.enabled,
    required this.advanced,
  });
  final String mode;
  final bool enabled, advanced;
  final StudioReference? reference;
  final ValueChanged<String> onMode;
  final ValueChanged<StudioReference?> onReference;
  final VoidCallback onVoice;

  Future<void> _pick(BuildContext context, bool video) async {
    try {
      final picked = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: video ? ['mp4'] : ['jpg', 'jpeg', 'png', 'webp'],
        withData: true,
        allowMultiple: false,
      );
      if (!context.mounted || picked == null) return;
      final f = picked.files.single;
      final limit = video ? 16 : 6;
      if (f.bytes == null || f.size > limit * 1024 * 1024 || f.size == 0) {
        throw AppStudioException('Choose one file up to $limit MB.');
      }
      onReference(StudioReference(f.name, f.bytes!, video));
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              e is AppStudioException
                  ? e.message
                  : 'Choose a local image or an MP4 recording.',
            ),
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final mb = ((reference?.bytes.length ?? 0) / 1048576).toStringAsFixed(1);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 6,
          runSpacing: 4,
          children: [
            ActionChip(
              avatar: const Icon(Icons.mic_none_rounded, size: 18),
              label: const Text('Tell Rici'),
              onPressed: enabled ? onVoice : null,
            ),
            ActionChip(
              avatar: const Icon(Icons.draw_outlined, size: 18),
              label: const Text('Sketch'),
              onPressed: enabled && advanced
                  ? () => _pick(context, false)
                  : null,
            ),
            ActionChip(
              avatar: const Icon(Icons.movie_outlined, size: 18),
              label: const Text('Recording'),
              onPressed: enabled && advanced
                  ? () => _pick(context, true)
                  : null,
            ),
          ],
        ),
        if (reference != null)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: reference!.video
                ? const Icon(Icons.movie)
                : Image.memory(
                    reference!.bytes,
                    width: 44,
                    height: 44,
                    cacheWidth: 100,
                    errorBuilder: (_, e, s) =>
                        const Icon(Icons.broken_image_outlined),
                  ),
            title: Text(
              reference!.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
            subtitle: Text('$mb MB · One build only'),
            trailing: IconButton(
              onPressed: enabled ? () => onReference(null) : null,
              icon: const Icon(Icons.close),
              tooltip: 'Remove reference',
            ),
          ),
        const SizedBox(height: 18),
        Text(
          'Choose how to build',
          style: Theme.of(
            context,
          ).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 10),
        LayoutBuilder(
          builder: (context, box) {
            final wide = box.maxWidth >= 760;
            return Wrap(
              spacing: 10,
              runSpacing: 8,
              children: [
                for (final e in buildChoices.entries)
                  SizedBox(
                    width: wide ? (box.maxWidth - 22) / 3 : box.maxWidth,
                    child: Semantics(
                      selected: mode == e.key,
                      button: true,
                      child: Material(
                        color: mode == e.key
                            ? cs.primaryContainer.withValues(alpha: .42)
                            : cs.surface,
                        shape: RoundedRectangleBorder(
                          side: BorderSide(
                            width: mode == e.key ? 1.8 : 1,
                            color: mode == e.key
                                ? cs.primary
                                : cs.outlineVariant,
                          ),
                          borderRadius: BorderRadius.circular(16),
                        ),
                        clipBehavior: Clip.antiAlias,
                        child: InkWell(
                          onTap: enabled && (advanced || e.key == 'quick')
                              ? () => onMode(e.key)
                              : null,
                          child: Padding(
                            padding: const EdgeInsets.all(13),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Icon(
                                      e.value.$2,
                                      size: 20,
                                      color: cs.primary,
                                    ),
                                    const SizedBox(width: 7),
                                    Expanded(
                                      child: Text(
                                        e.value.$1,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                    ),
                                    Icon(
                                      mode == e.key
                                          ? Icons.check_circle
                                          : Icons.circle_outlined,
                                      size: 18,
                                      color: mode == e.key
                                          ? cs.primary
                                          : cs.outline,
                                    ),
                                  ],
                                ),
                                if (wide || e.key == mode) ...[
                                  const SizedBox(height: 6),
                                  Text(
                                    e.value.$3,
                                    style: TextStyle(
                                      fontSize: 13,
                                      height: 1.35,
                                      color: cs.onSurfaceVariant,
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
        if (!advanced)
          const Padding(
            padding: EdgeInsets.only(top: 8),
            child: Text(
              'Advanced builds and uploads need the updated App Studio server.',
            ),
          ),
        const SizedBox(height: 14),
      ],
    );
  }
}

class RiciBrief extends StatefulWidget {
  const RiciBrief({super.key, required this.initial, required this.editing});
  final String initial;
  final bool editing;
  @override
  State<RiciBrief> createState() => _RiciBriefState();
}

class _RiciBriefState extends State<RiciBrief> {
  final _speech = SpeechToText();
  late final _text = TextEditingController(text: widget.initial);
  bool _starting = false, _listening = false;
  int _attempt = 0;
  String? _notice;
  @override
  void dispose() {
    _attempt++;
    if (_speech.isListening) _speech.cancel();
    _text.dispose();
    super.dispose();
  }

  Future<void> toggle() async {
    if (_starting) return;
    if (_listening) {
      await _speech.stop();
      if (mounted) setState(() => _listening = false);
      return;
    }
    final attempt = ++_attempt;
    setState(() {
      _starting = true;
      _notice = null;
    });
    try {
      final available = await _speech.initialize(
        onStatus: (s) {
          if (mounted) setState(() => _listening = s == 'listening');
        },
        onError: (e) {
          if (mounted) {
            setState(() {
              _listening = false;
              _notice = 'I couldn’t hear that. Try again or type below.';
            });
          }
        },
      );
      if (!mounted || attempt != _attempt) return;
      if (!available) throw StateError('Speech unavailable');
      final before = _text.text.trim();
      await _speech.listen(
        onResult: (result) {
          if (!mounted || attempt != _attempt) return;
          final value = [
            before,
            result.recognizedWords.trim(),
          ].where((s) => s.isNotEmpty).join(' ');
          final bounded = String.fromCharCodes(value.runes.take(5000));
          _text.value = TextEditingValue(
            text: bounded,
            selection: TextSelection.collapsed(offset: bounded.length),
          );
        },
      );
      if (!mounted) await _speech.cancel();
    } catch (_) {
      if (mounted) {
        setState(
          () => _notice =
              'Speech recognition is unavailable. You can still type the brief.',
        );
      }
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Tell Rici'),
    content: SingleChildScrollView(
      child: SizedBox(
        width: 440,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              widget.editing
                  ? 'What should change? Tell me which parts to keep.'
                  : 'Who will use your app? Walk me through their first task and how you want it to look.',
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _text,
              minLines: 3,
              maxLines: 7,
              maxLength: 5000,
              readOnly: _listening || _starting,
              decoration: const InputDecoration(
                labelText: 'Review your instructions',
                border: OutlineInputBorder(),
              ),
            ),
            OutlinedButton.icon(
              onPressed: _starting ? null : toggle,
              icon: Icon(_listening ? Icons.stop : Icons.mic_none),
              label: Text(_listening ? 'Stop listening' : 'Start dictation'),
            ),
            if (_notice != null) Text(_notice!),
            const SizedBox(height: 8),
            const Text(
              'Dictation uses your device’s speech service, which may process audio online. Only the reviewed text goes into your brief.',
              style: TextStyle(fontSize: 12),
            ),
          ],
        ),
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Cancel'),
      ),
      FilledButton(
        onPressed: _starting || _listening
            ? null
            : () => Navigator.pop(context, _text.text.trim()),
        child: const Text('Use instructions'),
      ),
    ],
  );
}
