import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../korlix_appearance_preferences.dart';
import '../korlix_theme.dart';
import '../korlix_screen_skin.dart';
import 'look.dart';

/// One device-local snapshot. The holiday look never overwrites the user's
/// actual choice. No account data or Rici prompts go into this record.
class HubAppearance extends ChangeNotifier {
  HubAppearance({
    Future<SharedPreferences> Function()? load,
    DateTime Function()? now,
    this.publish = false,
  }) : _load = load ?? SharedPreferences.getInstance,
       _now = now ?? DateTime.now;
  final bool publish;
  final Future<SharedPreferences> Function() _load;
  final DateTime Function() _now;
  static const key = 'korlix_hub_appearance_v3';
  static const profileLimit = 25;
  HubLook _saved = const HubLook(), _active = const HubLook();
  HubLook get saved => _saved;
  HubLook get active => _active;
  Map<String, HubLook> _profiles = {};
  Map<String, HubLook> get profiles => Map.unmodifiable(_profiles);
  int _revision = 0;
  Future<void>? _ready;
  Future<void> _writes = Future.value();
  Future<void> ready() => _ready ??= restore();
  Future<void> restore() async {
    final start = _revision;
    try {
      final prefs = await _load();
      if (_revision != start) return;
      Object? read(String key) {
        try {
          return jsonDecode(prefs.getString(key) ?? 'null');
        } catch (_) {
          return null;
        }
      }

      final raw = read(key);
      if (raw is Map) {
        final loaded = HubLook.decode(raw['look']);
        if (loaded != null) {
          _saved = loaded;
          final profiles = raw['profiles'];
          if (profiles is Map) {
            for (final e in profiles.entries.take(profileLimit)) {
              final v = HubLook.decode(e.value);
              if (e.key is String &&
                  e.key.toString().length <= 40 &&
                  v != null) {
                _profiles[e.key] = v;
              }
            }
          }
          return;
        }
      }
      final old = read(KorlixAppearancePreferences.storageKey);
      final legacy = prefs.getString('korlix_ui_theme');
      if ((old is Map && old['theme'] is String) || legacy != null) {
        final pair = KorlixAppearanceChoice(
          old is Map && old['theme'] is String ? old['theme'] : legacy!,
          old is Map && old['skin'] is String ? old['skin'] : 'classic',
        );
        _saved = HubLook(
          color: pair.themeId,
          skin: pair.skinId,
          layout: HomeLayout.original,
          subtitles: true,
          match: false,
        );
      }
    } catch (_) {
      /* Keep a usable hub when preferences are unavailable. */
    } finally {
      if (start == _revision) _publish();
    }
  }

  void _publish() {
    _active = _saved.scheduled(_now());
    if (publish) {
      kKorlixThemeNotifier.value = _active.base;
      kKorlixScreenSkinNotifier.value = _active.wrapper;
    }
    notifyListeners();
  }

  void refreshDate() {
    if (!_saved.december) return;
    final next = _saved.scheduled(_now());
    if (next.skin != _active.skin ||
        next.color != _active.color ||
        next.accent != _active.accent ||
        next.intensity != _active.intensity) {
      _publish();
    }
  }

  Future<bool> apply(HubLook look, {Map<String, HubLook>? profiles}) {
    _saved = look;
    if (profiles != null) {
      _profiles = Map.fromEntries(profiles.entries.take(profileLimit));
    }
    final version = ++_revision;
    _publish();
    final write = _writes.then((_) async {
      try {
        final store = await _load();
        if (version != _revision) return true;
        return await store.setString(
          key,
          jsonEncode({
            'look': _saved.toJson(),
            'profiles': _profiles.map((k, v) => MapEntry(k, v.toJson())),
          }),
        );
      } catch (_) {
        return false;
      }
    });
    _writes = write.then((_) {});
    return write;
  }
}

final hubAppearance = HubAppearance(publish: true);

/// The builder keeps the navigator mounted through style and calendar changes.
class HubThemeHost extends StatefulWidget {
  const HubThemeHost({super.key, required this.builder});
  final Widget Function(BuildContext, ThemeData) builder;
  @override
  State<HubThemeHost> createState() => _HubThemeHostState();
}

class _HubThemeHostState extends State<HubThemeHost>
    with WidgetsBindingObserver {
  Timer? _midnight;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(hubAppearance.ready());
    _arm();
  }

  void _arm() {
    _midnight?.cancel();
    final now = DateTime.now();
    _midnight = Timer(
      DateTime(now.year, now.month, now.day + 1).difference(now) +
          const Duration(seconds: 1),
      () {
        if (mounted) {
          hubAppearance.refreshDate();
          _arm();
        }
      },
    );
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      hubAppearance.refreshDate();
      _arm();
    }
  }

  @override
  void dispose() {
    _midnight?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: hubAppearance,
    builder: (context, _) {
      final look = hubAppearance.active;
      return HubLookScope(
        look: look,
        child: widget.builder(context, look.theme),
      );
    },
  );
}
