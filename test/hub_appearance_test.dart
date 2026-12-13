import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:ai_wiz_command_center/navigation/home_tool_catalog.dart';
import 'package:ai_wiz_command_center/theme/korlix_action_grid.dart';
import 'package:ai_wiz_command_center/theme/korlix_appearance_preferences.dart';
import 'package:ai_wiz_command_center/theme/korlix_theme.dart';
import 'package:ai_wiz_command_center/theme/studio/designer.dart';
import 'package:ai_wiz_command_center/theme/studio/keys.dart';
import 'package:ai_wiz_command_center/theme/studio/look.dart';
import 'package:ai_wiz_command_center/theme/studio/preferences.dart';
import 'package:ai_wiz_command_center/theme/studio/studio.dart';
import 'package:ai_wiz_command_center/theme/studio/workspace.dart';
import 'package:ai_wiz_command_center/app_studio/app_studio_screen.dart';
import 'app_studio_test.dart' show FakeApps, project, id;

List<HomeToolEntry> catalog([bool enterprise = true]) => searchableHomeTools(
  enterprise: enterprise,
  quickActionLabels: const [
    'Create an app',
    'Imagine a picture',
    'Improve my picture',
  ],
);
Widget host(
  HubLook look,
  Widget child, {
  double scale = 1,
  bool high = false,
}) => MaterialApp(
  theme: look.theme,
  home: HubLookScope(
    look: look,
    child: Builder(
      builder: (context) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: TextScaler.linear(scale), highContrast: high),
        child: Scaffold(body: child),
      ),
    ),
  ),
);
void screen(WidgetTester t, Size size) {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = size;
  addTearDown(t.view.resetDevicePixelRatio);
  addTearDown(t.view.resetPhysicalSize);
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  test(
    'fresh installation starts with Crystal Keys and the Everyday Pearl Glass look',
    () async {
      final repo = HubAppearance();
      await repo.ready();
      expect(repo.active.keys, KeyFinish.crystal);
      expect(repo.active.color, 'lagoon');
      expect(repo.active.material, StudioSkin.pearl);
      expect(repo.active.layout, HomeLayout.everyday);
      expect(repo.active.december, false);
    },
  );
  test(
    'legacy palettes and skins survive, as does the old home order',
    () async {
      for (final id in korlixThemeIds) {
        SharedPreferences.setMockInitialValues({
          KorlixAppearancePreferences.storageKey: jsonEncode({
            'theme': id,
            'skin': 'ribbon',
          }),
        });
        final repo = HubAppearance();
        await repo.ready();
        expect(repo.active.color, id);
        expect(repo.active.skin, 'ribbon');
        expect(repo.active.layout, HomeLayout.original);
        expect(repo.active.keys, KeyFinish.crystal);
      }
      SharedPreferences.setMockInitialValues({
        'korlix_ui_theme': 'ultra_gold',
        HubAppearance.key: 'malformed',
      });
      final repo = HubAppearance();
      await repo.ready();
      expect(repo.active.color, 'ultra_gold');
    },
  );
  test(
    'seasonal switch preserves accent, pins, and profiles through restart and January',
    () async {
      var now = DateTime(2026, 11, 30);
      final repo = HubAppearance(now: () => now);
      await repo.ready();
      const chosen = HubLook(
        color: 'paper',
        keys: KeyFinish.orbit,
        intensity: 28,
        layout: HomeLayout.creator,
        accent: 0xff334455,
        match: false,
        december: true,
        pins: ['Voice', 'Logo Studio'],
      );
      expect(await repo.apply(chosen, profiles: {'Work': chosen}), true);
      now = DateTime(2026, 12, 1);
      repo.refreshDate();
      expect(repo.active.color, 'cranberry');
      expect(repo.active.keys, KeyFinish.orbit);
      expect(repo.active.accent, isNull);
      expect(repo.active.pins, chosen.pins);
      final next = HubAppearance(now: () => now);
      await next.ready();
      expect(next.active.material, StudioSkin.silk);
      expect(next.profiles['Work']!.toJson(), chosen.toJson());
      now = DateTime(2027);
      next.refreshDate();
      expect(next.active.toJson(), chosen.toJson());
    },
  );
  test('late reads and queued saves cannot revert the last choice', () async {
    final wait = Completer<SharedPreferences>();
    final repo = HubAppearance(load: () => wait.future);
    final restore = repo.ready();
    final first = repo.apply(const HubLook(keys: KeyFinish.neon));
    final last = repo.apply(const HubLook(keys: KeyFinish.porcelain));
    wait.complete(await SharedPreferences.getInstance());
    await restore;
    await first;
    await last;
    final check = HubAppearance();
    await check.ready();
    expect(check.saved.keys, KeyFinish.porcelain);
  });
  test(
    'custom accents are legible on every new palette with matching or independent colors',
    () {
      for (final id in colorways.keys) {
        for (final custom in [
          null,
          Colors.white,
          Colors.black,
          Colors.yellow,
          Colors.cyan,
          const Color(0xff787878),
        ]) {
          final p = studioPalette(id, custom);
          for (final surface in [p.panel, p.panelSoft, p.backgroundMid]) {
            expect(
              studioContrast(p.primary, surface),
              greaterThanOrEqualTo(4.5),
              reason: id,
            );
            expect(
              studioContrast(p.text, surface),
              greaterThanOrEqualTo(4.5),
              reason: id,
            );
          }
          expect(
            studioContrast(p.primary, p.textOnAccent),
            greaterThanOrEqualTo(4.5),
          );
        }
      }
      expect(parseAccent('#12345'), isNull);
      expect(
        const HubLook().chooseSkin(StudioSkin.flow.id).color,
        'ultraviolet',
      );
      expect(
        const HubLook()
            .chooseColor('paper')
            .chooseSkin(StudioSkin.flow.id)
            .color,
        'paper',
      );
    },
  );
  test(
    'designer maps requests, never loads unknown controls or changes pins from model output',
    () {
      const current = HubLook(pins: ['Voice']);
      final design = quickDesign(
        current,
        'Give me black and gold luxury with round buttons and my business tools',
      )!;
      expect(design.material, StudioSkin.midnight);
      expect(design.color, 'champagne');
      expect(design.layout, HomeLayout.sales);
      expect(design.keys, KeyFinish.orbit);
      expect(quickDesign(current, 'unknown'), isNull);
      expect(
        parseDesign(
          current,
          '{"skin":"unknown","route":"/admin","keys":"other"}',
        ),
        isNull,
      );
      final safe = parseDesign(
        current,
        '```json\n{"keys":"neon","color":"paper","december":true,"pins":["Payroll"]}\n```',
      )!;
      expect(safe.pins, ['Voice']);
      expect(safe.keys, KeyFinish.neon);
      expect(safe.december, isFalse);
      expect(parseDesign(current, 'my malformed response'), isNull);
    },
  );
  test(
    'all homes resolve four unique, allowed tools even after plan downgrade',
    () {
      for (final mode in HomeLayout.values) {
        final requested = HubLook(
          layout: mode,
          pins: const [
            'Payroll',
            'Funnel Studio',
            'Create an app',
            'App Studio',
          ],
        );
        final pins = layoutTools(requested, catalog(false));
        expect(pins.map((e) => e.identity).toSet().length, 4);
        expect(
          pins.map((e) => e.label).any(homeEnterpriseTools.contains),
          false,
        );
        expect(layoutTools(requested, catalog()).first.label, 'Payroll');
      }
    },
  );
  test('Sales desk uses upcoming confirmed appointments on the local date', () {
    final now = DateTime(2026, 12, 13, 12);
    final data = DeskSummary.sales(
      {
        'categories': {'lead': 17},
      },
      {
        'bookings': [
          for (final hour in [30, -1, 2])
            {
              'state': 'confirmed',
              'starts_at': now
                  .add(Duration(hours: hour))
                  .toUtc()
                  .toIso8601String(),
            },
          {
            'state': 'cancelled',
            'starts_at': now.add(const Duration(minutes: 5)).toIso8601String(),
          },
          {'state': 'confirmed', 'starts_at': 'invalid'},
        ],
      },
      now,
    );
    expect(data.leads, 17);
    expect(data.meetings, 1);
    expect(data.next, now.add(const Duration(hours: 2)));
    expect(DeskSummary.sales(null, null, now).leads, isNull);
  });
  for (final finish in KeyFinish.values) {
    testWidgets(
      '${finish.title} keeps full-tile touch, focus, keyboard, access and disabled behavior',
      (t) async {
        final focus = FocusNode();
        addTearDown(focus.dispose);
        final look = HubLook(color: 'cranberry', keys: finish, motion: false);
        int calls = 0;
        Widget button(bool enabled) => host(
          look,
          Center(
            child: SizedBox(
              width: 166,
              height: 136,
              child: HubActionButton(
                label: 'Voice',
                icon: Icons.mic_rounded,
                focusNode: focus,
                locked: true,
                selected: true,
                onPressed: enabled ? () => calls++ : null,
              ),
            ),
          ),
        );
        await t.pumpWidget(button(true));
        await t.pumpAndSettle();
        final face = find.byType(HubActionButton);
        final paint = t
            .widgetList<CustomPaint>(
              find.descendant(of: face, matching: find.byType(CustomPaint)),
            )
            .map((e) => e.painter)
            .whereType<KeyPainter>()
            .single;
        expect(paint.finish, finish);
        expect(paint.colors.id, 'teal');
        expect(find.byIcon(Icons.lock_rounded), findsOneWidget);
        await t.tapAt(t.getTopLeft(face) + const Offset(9, 9));
        focus.requestFocus();
        await t.pumpAndSettle();
        await t.sendKeyEvent(LogicalKeyboardKey.enter);
        await t.sendKeyEvent(LogicalKeyboardKey.space);
        await t.pumpAndSettle();
        expect(calls, 3);
        await t.pumpWidget(button(false));
        await t.pumpAndSettle();
        await t.tap(face);
        expect(calls, 3);
        expect(t.takeException(), isNull);
      },
    );
  }
  testWidgets(
    'all finishes fit long labels at narrow widths and enlarged text',
    (t) async {
      screen(t, const Size(320, 720));
      for (final finish in KeyFinish.values) {
        for (final scale in [1.0, 1.4, 2.0]) {
          final look = HubLook(keys: finish, subtitles: true);
          await t.pumpWidget(
            host(
              look,
              SingleChildScrollView(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: KorlixActionGrid(
                    children: [
                      for (final label in [
                        'Cybersecurity Defender',
                        'Improve my picture',
                        'Business Directory',
                        'KORLIX Social',
                      ])
                        HubActionButton(
                          label: label,
                          subtitle: 'Restore, relight & refine',
                          onPressed: () {},
                          icon: Icons.image,
                        ),
                    ],
                  ),
                ),
              ),
              scale: scale,
            ),
          );
          await t.pumpAndSettle();
          expect(t.takeException(), isNull, reason: '$finish $scale');
        }
      }
    },
  );
  testWidgets(
    'Sales desk refresh and Creator resume handle a stale response safely',
    (t) async {
      final old = Completer<DeskSummary>();
      var opened = '';
      Widget desk(HomeLayout mode) {
        final look = HubLook(layout: mode);
        return host(
          look,
          SingleChildScrollView(
            child: StudioWorkspace(
              look: look,
              available: catalog(),
              onEdit: () {},
              busy: false,
              load: (m) async => m == HomeLayout.sales
                  ? old.future
                  : const DeskSummary(project: 'p', title: 'My project'),
              onOpen: (e) async {
                opened = e.label;
              },
              resume: (id) async {
                opened = id;
              },
            ),
          ),
        );
      }

      await t.pumpWidget(desk(HomeLayout.sales));
      await t.pump();
      await t.pumpWidget(desk(HomeLayout.creator));
      await t.pumpAndSettle();
      old.complete(const DeskSummary(leads: 42));
      await t.pumpAndSettle();
      expect(find.text('Resume My project'), findsOneWidget);
      await t.tap(find.text('Resume My project'));
      await t.pumpAndSettle();
      expect(opened, 'p');
      await t.pumpWidget(desk(HomeLayout.sales));
      await t.pumpAndSettle();
      await t.tap(find.text('42 leads · Open CRM'));
      await t.pumpAndSettle();
      expect(opened, 'Contacts CRM');
    },
  );
  testWidgets(
    'Creator opens only the selected project still returned for this account',
    (t) async {
      for (final allowed in [true, false]) {
        final apps = FakeApps()..rows = [project()];
        await t.pumpWidget(
          MaterialApp(
            home: AppStudioScreen(
              key: UniqueKey(),
              client: apps,
              initialProject: allowed ? id : 'removed',
              ensureConsent: (_) async => false,
              previewBuilder: (_) => const Text('Preview'),
            ),
          ),
        );
        await t.pumpAndSettle();
        expect(apps.current?['id'], allowed ? id : null);
        expect(apps.builds, isEmpty);
        expect(apps.creates, isEmpty);
      }
    },
  );

  testWidgets(
    'studio drafts cancel without a write and apply returns the edited selection',
    (t) async {
      screen(t, const Size(1024, 768));
      StudioSelection? picked;
      final initial = StudioSelection(const HubLook(), {});
      await t.pumpWidget(
        MaterialApp(
          theme: initial.look.theme,
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () async {
                  picked = await Navigator.push<StudioSelection>(
                    context,
                    MaterialPageRoute(
                      builder: (_) => AppearanceStudio(
                        initial: initial,
                        tools: catalog(),
                        suggest: (_, _) async => '{"keys":"neon"}',
                      ),
                    ),
                  );
                },
                child: const Text('Editor'),
              ),
            ),
          ),
        ),
      );
      Future<void> tap(Finder f) async {
        await t.ensureVisible(f);
        await t.pumpAndSettle();
        await t.tap(f);
        await t.pumpAndSettle();
      }

      await tap(find.text('Editor'));
      await tap(find.text('Neon Edge'));
      await tap(find.byType(CloseButton));
      expect(picked, isNull);
      await tap(find.text('Editor'));
      await tap(find.text('Orbit'));
      await tap(find.text('Skins'));
      await tap(find.text('Midnight Gold'));
      await tap(find.text('Templates'));
      await tap(find.text('Sales desk').last);
      await tap(find.byTooltip('Save look'));
      await t.enterText(find.byType(TextField), 'Business');
      await tap(find.text('Save'));
      await tap(find.text('Apply'));
      expect(picked!.look.keys, KeyFinish.orbit);
      expect(picked!.look.material, StudioSkin.midnight);
      expect(picked!.look.layout, HomeLayout.sales);
      expect(picked!.profiles['Business']!.toJson(), picked!.look.toJson());
      expect(initial.look.keys, KeyFinish.crystal);
    },
  );
  testWidgets(
    'editor pages fit small phone, landscape, tablet and large text',
    (t) async {
      screen(t, const Size(320, 640));
      for (final size in [
        const Size(320, 640),
        const Size(690, 320),
        const Size(1024, 768),
      ]) {
        t.view.physicalSize = size;
        for (final page in StudioPage.values) {
          for (final scale in [1.0, 1.8]) {
            const look = HubLook();
            await t.pumpWidget(
              host(
                look,
                AppearanceStudio(
                  key: UniqueKey(),
                  initial: StudioSelection(look, {}),
                  start: page,
                  tools: catalog(),
                  suggest: (_, _) async => null,
                ),
                scale: scale,
              ),
            );
            await t.pumpAndSettle();
            expect(t.takeException(), isNull, reason: '$size $page $scale');
          }
        }
      }
    },
  );

  testWidgets(
    'the navigator keeps its state while a button-only change and a color change propagate',
    (t) async {
      await hubAppearance.ready();
      final navigator = GlobalKey<NavigatorState>();
      await t.pumpWidget(
        HubThemeHost(
          builder: (_, theme) => MaterialApp(
            navigatorKey: navigator,
            theme: theme,
            home: const Scaffold(body: Text('Start')),
          ),
        ),
      );
      final app = navigator.currentState!;
      unawaited(
        app.push(
          MaterialPageRoute<void>(
            builder: (context) => Scaffold(
              body: Text(
                '${HubLookScope.maybeOf(context)!.keys.title} · ${korlixSkinOf(context).label}',
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Crystal Keys · Lagoon'), findsOneWidget);
      await hubAppearance.apply(const HubLook(keys: KeyFinish.porcelain));
      await t.pumpAndSettle();
      expect(find.text('Porcelain · Lagoon'), findsOneWidget);
      await hubAppearance.apply(
        const HubLook(keys: KeyFinish.neon, color: 'champagne'),
      );
      await t.pumpAndSettle();
      expect(find.text('Neon Edge · Champagne'), findsOneWidget);
      expect(navigator.currentState, same(app));
      await t.pumpWidget(const SizedBox());
      await hubAppearance.apply(const HubLook());
    },
  );
  testWidgets('high contrast keeps the native control without paint effects', (
    t,
  ) async {
    var taps = 0;
    await t.pumpWidget(
      host(
        const HubLook(),
        SizedBox(
          width: 160,
          height: 140,
          child: HubActionButton(label: 'Upload', onPressed: () => taps++),
        ),
        high: true,
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.text('Upload'));
    expect(taps, 1);
    expect(
      t
          .widgetList<CustomPaint>(find.byType(CustomPaint))
          .map((w) => w.painter)
          .whereType<KeyPainter>(),
      isEmpty,
    );
  });
  testWidgets(
    'an explicit Rici request proposes a look without granting access or writing settings',
    (t) async {
      var calls = 0;
      HubLook? next;
      await t.pumpWidget(
        host(
          const HubLook(),
          SingleChildScrollView(
            child: ThemeDesigner(
              look: const HubLook(pins: ['Contacts CRM']),
              onPreview: (value) => next = value,
              suggest: (_, command) async {
                calls++;
                expect(command, contains('Luxury for business'));
                expect(command, isNot(contains('Contacts CRM')));
                return '{"skin":"midnight","keys":"neon","layout":"sales","pins":["Payroll"],"route":"admin"}';
              },
            ),
          ),
        ),
      );
      await t.enterText(find.byType(TextField), 'Luxury for business');
      await t.tap(find.text('Preview keywords · Free'));
      await t.pumpAndSettle();
      expect(calls, 0);
      expect(next!.keys, KeyFinish.crystal);
      await t.tap(find.text('Ask Rici · Uses chat credits'));
      await t.pumpAndSettle();
      expect(calls, 1);
      expect(next!.keys, KeyFinish.neon);
      expect(next!.pins, isEmpty);
      expect(
        (await SharedPreferences.getInstance()).containsKey(HubAppearance.key),
        isFalse,
      );
    },
  );
  testWidgets('pin swaps and custom accent preview support undo and reset', (
    t,
  ) async {
    screen(t, const Size(1024, 850));
    const initial = HubLook(
      pins: ['App Studio', 'Contacts CRM', 'Voice', 'Camera Ask'],
    );
    await t.pumpWidget(
      host(
        initial,
        AppearanceStudio(
          initial: StudioSelection(initial, {}),
          tools: catalog(),
          start: StudioPage.layouts,
          suggest: (_, _) async => null,
        ),
      ),
    );
    Future<void> tap(Finder f) async {
      await t.ensureVisible(f);
      await t.pumpAndSettle();
      await t.tap(f);
      await t.pumpAndSettle();
    }

    await tap(find.text('1. App Studio'));
    await t.enterText(
      find.byKey(const ValueKey('tool-search')),
      'contacts crm',
    );
    await t.pumpAndSettle();
    await tap(find.text('Contacts CRM'));
    expect(find.text('1. CRM'), findsOneWidget);
    expect(find.text('2. App Studio'), findsOneWidget);
    await tap(find.byTooltip('Undo'));
    expect(find.text('1. App Studio'), findsOneWidget);
    await tap(find.text('Colors'));
    await tap(find.textContaining('Custom accent'));
    await t.enterText(find.byType(TextField), '#123');
    await t.pumpAndSettle();
    expect(find.textContaining('Enter six hex digits'), findsOneWidget);
    await t.enterText(find.byType(TextField), '#4B213F');
    await t.pumpAndSettle();
    await tap(find.text('Preview'));
    expect(find.text('Custom accent · #4B213F'), findsOneWidget);
    await tap(find.text('Reset'));
    expect(find.text('Custom accent · #00716D'), findsOneWidget);
  });
}
