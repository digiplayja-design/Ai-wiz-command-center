import 'package:flutter/material.dart';
import '../korlix_theme.dart';
import '../korlix_screen_skin.dart';
import 'look.dart';

/// One decoded atlas feeds the full backdrop, banners and small swatches.
/// A narrow crop inside each quadrant prevents bleeding on high-DPI screens.
class SkinArt extends StatelessWidget {
  const SkinArt(this.skin, {super.key});
  final StudioSkin skin;
  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: ClipRect(
      child: FittedBox(
        fit: BoxFit.cover,
        clipBehavior: Clip.hardEdge,
        child: SizedBox(
          width: 762,
          height: 506,
          child: ClipRect(
            child: OverflowBox(
              minWidth: 1536,
              maxWidth: 1536,
              minHeight: 1024,
              maxHeight: 1024,
              alignment: Alignment(
                skin.index.isOdd ? .992 : -.992,
                skin.index < 2 ? -.988 : .988,
              ),
              child: Image.asset(
                'assets/appearance/materials.png',
                width: 1536,
                height: 1024,
                fit: BoxFit.fill,
                errorBuilder: (_, error, stack) =>
                    ColoredBox(color: studioPalette(skin.palette).primary),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

class StudioBackdrop extends StatelessWidget {
  const StudioBackdrop({super.key, required this.look, required this.child});
  final HubLook look;
  final Widget child;
  @override
  Widget build(BuildContext context) {
    final palette = korlixSkinOf(context);
    final material = look.material;
    final high = MediaQuery.highContrastOf(context);
    return ColoredBox(
      color: palette.backgroundMid,
      child: Stack(
        fit: StackFit.expand,
        children: [
          Positioned.fill(
            child: IgnorePointer(
              child: RepaintBoundary(
                child: Opacity(
                  opacity: high
                      ? 0
                      : look.intensity / 100 * (material == null ? 1 : .14),
                  child: material == null
                      ? CustomPaint(
                          painter: KorlixScreenSkinPainter(
                            palette,
                            look.wrapper,
                          ),
                        )
                      : SkinArt(material),
                ),
              ),
            ),
          ),
          child,
        ],
      ),
    );
  }
}

/// Reused by the home surface and the noninteractive sample inside the editor.
class StudioHero extends StatelessWidget {
  const StudioHero({
    super.key,
    required this.look,
    required this.onTap,
    required this.label,
    required this.icon,
  });
  final HubLook look;
  final VoidCallback? onTap;
  final String label;
  final IconData icon;
  @override
  Widget build(BuildContext context) {
    final c = korlixSkinOf(context);
    final material = look.material;
    final show =
        material != null &&
        look.intensity > 0 &&
        !MediaQuery.highContrastOf(context);
    final radius = BorderRadius.circular(switch (material) {
      StudioSkin.midnight => 17,
      StudioSkin.silk => 32,
      StudioSkin.flow => 21,
      _ => 26,
    });
    return ClipRRect(
      borderRadius: radius,
      child: ColoredBox(
        color: c.panelDeep,
        child: Stack(
          children: [
            if (show)
              Positioned.fill(
                child: Opacity(
                  opacity: look.intensity / 100,
                  child: SkinArt(material),
                ),
              ),
            Padding(
              padding: EdgeInsets.fromLTRB(15, show ? 115 : 12, 15, 13),
              child: Center(
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(
                    foregroundColor: c.textOnAccent,
                    backgroundColor: c.primary,
                    elevation: 0,
                    side: BorderSide(
                      color: c.textOnAccent.withValues(alpha: .55),
                      width: 1.4,
                    ),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 22,
                      vertical: 12,
                    ),
                    shape: const StadiumBorder(),
                  ),
                  onPressed: onTap,
                  icon: Icon(icon),
                  label: Text(
                    label,
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
