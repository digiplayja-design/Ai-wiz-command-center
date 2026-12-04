import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'rici_avatar_beta.dart';

class RiciHomeCallButtons extends StatefulWidget {
  const RiciHomeCallButtons({super.key, required this.onVideo, required this.onAudio});
  final VoidCallback? onVideo;
  final VoidCallback? onAudio;
  @override
  State<RiciHomeCallButtons> createState() => _RiciHomeCallButtonsState();
}

class _RiciHomeCallButtonsState extends State<RiciHomeCallButtons> with SingleTickerProviderStateMixin {
  late final AnimationController motion =
      AnimationController(vsync: this, duration: const Duration(seconds: 4));

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      motion.stop();
      motion.value = 0;
    } else if (!motion.isAnimating) {
      motion.repeat();
    }
  }

  @override
  void dispose() {
    motion.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const Text(RiciAvatarBeta.notice),
      const SizedBox(height: 12),
      Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 580),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Semantics(label: 'Live Convo Video Call with Rici, new', button: true,
            enabled: widget.onVideo != null, onTap: widget.onVideo,
            child: ExcludeSemantics(child: TextButton(
              style: TextButton.styleFrom(padding: EdgeInsets.zero,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17))),
              onPressed: widget.onVideo,
              child: AspectRatio(aspectRatio: 2, child: LayoutBuilder(builder: (context, box) {
                final width = box.maxWidth;
                return Stack(children: [
                  Positioned.fill(top: width * .03, child: Image.asset('assets/rici_avatar/frame.webp', fit: BoxFit.fill)),
                  Positioned(left: width * .076, top: width * .10, bottom: width * .07, width: width * .43,
                    child: FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft,
                      child: const Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('LIVE CONVO', style: TextStyle(fontSize: 14, letterSpacing: 2,
                          fontWeight: FontWeight.w700, color: Color(0xffffdf99))),
                        Text('Video Call\nwith Rici', style: TextStyle(fontFamily: 'Georgia', height: 1,
                          fontSize: 38, color: Color(0xfffff6e5))),
                      ]))),
                  Positioned(top: 0, right: 0, width: width * .16,
                    child: AnimatedBuilder(animation: motion,
                      child: Image.asset('assets/rici_avatar/star.webp'),
                      builder: (_, child) => Opacity(opacity: .87 + .13 * math.cos(motion.value * 2 * math.pi), child: child))),
                ]);
              })),
            ))),
          const SizedBox(height: 8),
          AnimatedBuilder(animation: motion, builder: (context, _) {
            final phase = motion.value * math.pi * 2;
            final glow = (1 - math.cos(phase)) / 2;
            return Transform.translate(offset: Offset(0, -2 * glow), child: DecoratedBox(
              decoration: BoxDecoration(borderRadius: BorderRadius.circular(17),
                border: Border.all(color: const Color(0xff7cc7f3)),
                gradient: LinearGradient(begin: Alignment(-1.6 + glow, -1), end: Alignment(1.4 + glow, 1),
                  colors: const [Color(0xe6c6e9ff), Color(0xeef0fbff), Color(0xd9a4d8f5)]),
                boxShadow: [BoxShadow(color: Color.fromRGBO(44, 169, 255, .33 + .18 * glow), blurRadius: 9 + 6 * glow)]),
              child: TextButton(onPressed: widget.onAudio, style: TextButton.styleFrom(
                foregroundColor: const Color(0xff103b61), minimumSize: const Size(0, 58),
                padding: const EdgeInsets.symmetric(horizontal: 16)),
                child: Row(children: [
                  const Icon(Icons.mic_rounded), const SizedBox(width: 10),
                  const Expanded(child: Text('Live Convo Audio', style: TextStyle(fontWeight: FontWeight.bold))),
                  ExcludeSemantics(child: Row(children: List.generate(9, (i) => Container(
                    margin: const EdgeInsets.symmetric(horizontal: 1), width: 2,
                    height: 5 + 13 * math.sin(phase * 3 + i * 1.7).abs(), color: const Color(0xff197dba))))),
                ]))));
          }),
        ]))),
    ],
  );
}
