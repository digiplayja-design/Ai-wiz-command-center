import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';

import '../reviews/korlix_store_review.dart';

const _iosListing = 'https://apps.apple.com/app/id6783100102';

int? _installedHubBuild;

Future<int> korlixInstalledHubBuild() async {
  if (kIsWeb ||
      ![
        TargetPlatform.android,
        TargetPlatform.iOS,
      ].contains(defaultTargetPlatform))
    return 0;
  if (_installedHubBuild != null) return _installedHubBuild!;
  try {
    final info = await PackageInfo.fromPlatform().timeout(
      const Duration(seconds: 2),
    );
    if (info.packageName != 'com.korlixdeveloper.korlixai') return 0;
    final build = int.tryParse(info.buildNumber) ?? 0;
    if (build > 0) _installedHubBuild = build;
    return build;
  } catch (_) {
    return 0;
  }
}

Map<String, String> get korlixHubBuildHeaders => _installedHubBuild == null
    ? const {}
    : {'X-Korlix-Hub-Build': '$_installedHubBuild'};

/// Applies the hub's store-specific minimum on startup and foreground return.
/// The published minimum is zero until that store's update is available.
class KorlixHubUpdate extends StatefulWidget {
  const KorlixHubUpdate({
    super.key,
    required this.baseUrl,
    required this.child,
    this.client,
    this.installedBuild,
    this.openStore,
  });
  final String baseUrl;
  final Widget child;
  final http.Client? client;
  final Future<int> Function()? installedBuild;
  final Future<bool> Function(Uri)? openStore;
  @override
  State<KorlixHubUpdate> createState() => _KorlixHubUpdateState();
}

class _KorlixHubUpdateState extends State<KorlixHubUpdate>
    with WidgetsBindingObserver {
  bool _blocked = false, _busy = false;
  bool _loadingSavedPolicy =
      !kIsWeb &&
      [
        TargetPlatform.android,
        TargetPlatform.iOS,
      ].contains(defaultTargetPlatform);
  String? _error;
  String get _platform => defaultTargetPlatform.name;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_refresh());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(_refresh());
  }

  Future<void> _refresh() async {
    if (_busy || kIsWeb || !['android', 'iOS'].contains(_platform)) return;
    _busy = true;
    final platform = _platform.toLowerCase(),
        key = 'korlix.hub.minimum.$platform';
    try {
      final build =
          await (widget.installedBuild?.call() ?? korlixInstalledHubBuild());
      if (build <= 0 || !mounted) return;
      final prefs = await SharedPreferences.getInstance();
      if (!mounted) return;
      final cached = prefs.getInt(key) ?? 0;
      if (_loadingSavedPolicy || _blocked != (build < cached)) {
        setState(() {
          _loadingSavedPolicy = false;
          _blocked = build < cached;
        });
      }
      final get = widget.client?.get ?? http.get;
      final response = await get(
        Uri.parse('${widget.baseUrl}/api/hub/update-policy/$platform'),
      ).timeout(const Duration(seconds: 5));
      if (!mounted || response.statusCode != 200) return;
      final data = jsonDecode(response.body);
      if (data is! Map || data['minimumBuild'] is! int) return;
      final minimum = data['minimumBuild'] as int;
      if (minimum < 0 || minimum > 999999999) return;
      if (_blocked != (build < minimum) || _error != null)
        setState(() {
          _blocked = build < minimum;
          _error = null;
        });
      if (cached != minimum) await prefs.setInt(key, minimum);
    } catch (_) {
      // Continue to honor the last confirmed policy during an outage.
    } finally {
      _busy = false;
      if (_loadingSavedPolicy && mounted)
        setState(() => _loadingSavedPolicy = false);
    }
  }

  Future<void> _store() async {
    final uri = Uri.parse(
      _platform == 'iOS' ? _iosListing : korlixGooglePlayListingUrl,
    );
    try {
      if (await (widget.openStore?.call(uri) ??
          launchUrl(uri, mode: LaunchMode.externalApplication)))
        return;
    } catch (_) {}
    if (mounted)
      setState(
        () => _error =
            'Open your app store and search for Korlix AI by Korlix LLC.',
      );
  }

  @override
  Widget build(BuildContext context) {
    if (_loadingSavedPolicy)
      return const ColoredBox(
        color: Colors.white,
        child: Center(child: CircularProgressIndicator()),
      );
    if (!_blocked) return widget.child;
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(28),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    'Update Korlix AI',
                    style: Theme.of(context).textTheme.headlineMedium,
                  ),
                  const SizedBox(height: 12),
                  const Text(
                    'Install the latest version to continue using your account.',
                  ),
                  const SizedBox(height: 24),
                  FilledButton(
                    onPressed: _store,
                    child: Text(
                      _platform == 'iOS'
                          ? 'Open App Store'
                          : 'Open Google Play',
                    ),
                  ),
                  TextButton(
                    onPressed: _refresh,
                    child: const Text('Check again'),
                  ),
                  if (_error != null) Text(_error!),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
