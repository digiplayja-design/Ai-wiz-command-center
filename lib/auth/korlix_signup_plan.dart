import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../billing/korlix_apple_billing.dart';

/// Only a preference to open a review screen; never a subscription entitlement.
class KorlixSignupPlanIntent {
  static String _key(String userId) => 'korlix_signup_plan_v1_$userId';
  static Future<void> save(String? userId, String tier) async {
    if (userId == null || !['ultra', 'pro', 'basic'].contains(tier)) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_key(userId), tier);
  }

  static String? userId(String? token) {
    try {
      final body = jsonDecode(
        utf8.decode(
          base64Url.decode(base64Url.normalize(token!.split('.')[1])),
        ),
      );
      return body['sub'] as String?;
    } catch (_) {
      return null;
    }
  }

  static Future<String?> read(String? token) async {
    final id = userId(token);
    if (id == null) return null;
    final prefs = await SharedPreferences.getInstance();
    if (prefs.getBool('${_key(id)}_reviewed') == true) return null;
    final saved = prefs.getString(_key(id));
    if (saved != null) return saved;
    // Metadata is only a review preference, never permission or paid access.
    try {
      final body = jsonDecode(
        utf8.decode(
          base64Url.decode(base64Url.normalize(token!.split('.')[1])),
        ),
      );
      final intent = body['user_metadata']?['korlix_signup_plan'];
      return ['ultra', 'pro', 'basic'].contains(intent)
          ? intent as String
          : null;
    } catch (_) {
      return null;
    }
  }

  static Future<void> clear(String? token) async {
    final id = userId(token);
    if (id != null) {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool('${_key(id)}_reviewed', true);
      await prefs.remove(_key(id));
    }
  }
}

String korlixSignupPlanName(String tier) => switch (tier) {
  'ultra' => 'Ultra Premium',
  'pro' => 'Pro',
  _ => 'Free Basic',
};

class KorlixSignupPlanPicker extends StatefulWidget {
  const KorlixSignupPlanPicker({
    super.key,
    required this.onChanged,
    required this.onSignIn,
    required this.onAccessibility,
    this.billing,
  });
  final ValueChanged<String> onChanged;
  final VoidCallback onSignIn, onAccessibility;
  final KorlixAppleBillingService? billing;
  @override
  State<KorlixSignupPlanPicker> createState() => _SignupPlanPickerState();
}

class _SignupPlanPickerState extends State<KorlixSignupPlanPicker> {
  static const wine = Color(0xff821332);
  static const ink = Color(0xff2c2023);
  static const muted = Color(0xff605459);
  late final service = widget.billing ?? KorlixAppleBillingService.instance;
  @override
  void initState() {
    super.initState();
    if (service.isStorePlatform) unawaited(service.refreshProducts());
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: Colors.white,
    body: SafeArea(
      child: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 464),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Image.asset(
                      'assets/holiday_signin/mark.png',
                      width: 29,
                      height: 34,
                      excludeFromSemantics: true,
                    ),
                    const SizedBox(width: 9),
                    const Expanded(
                      child: Text(
                        'KORLIX AI',
                        style: TextStyle(
                          fontSize: 16,
                          letterSpacing: 1.6,
                          fontWeight: FontWeight.w800,
                          color: ink,
                        ),
                      ),
                    ),
                    TextButton(
                      onPressed: widget.onSignIn,
                      child: const Text(
                        'Sign in',
                        style: TextStyle(color: wine),
                      ),
                    ),
                  ],
                ),
                const Divider(color: Color(0xffede5e7)),
                const SizedBox(height: 12),
                Semantics(
                  header: true,
                  child: const Text(
                    'Choose your plan',
                    style: TextStyle(
                      fontFamily: 'KorlixSignupTitle',
                      fontSize: 34,
                      color: ink,
                      height: 1.15,
                    ),
                  ),
                ),
                const SizedBox(height: 5),
                const Text(
                  'Start with a free trial or join with Basic.',
                  style: TextStyle(color: muted),
                ),
                const SizedBox(height: 16),
                ListenableBuilder(
                  listenable: service,
                  builder: (context, _) => Column(
                    children: [
                      _paid('ultra'),
                      const SizedBox(height: 10),
                      _paid('pro'),
                    ],
                  ),
                ),
                const SizedBox(height: 10),
                OutlinedButton(
                  key: const Key('signup-plan-basic'),
                  onPressed: () => widget.onChanged('basic'),
                  style: OutlinedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 16,
                      vertical: 10,
                    ),
                    minimumSize: const Size.fromHeight(56),
                    foregroundColor: ink,
                    backgroundColor: const Color(0xfffaf8f6),
                    side: const BorderSide(color: Color(0xffe0d5d9)),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(13),
                    ),
                  ),
                  child: const Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Continue with free Basic',
                              style: TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            Text(
                              'Limited daily access · No subscription',
                              style: TextStyle(fontSize: 13, color: muted),
                            ),
                          ],
                        ),
                      ),
                      Icon(Icons.arrow_forward, size: 18),
                    ],
                  ),
                ),
                const SizedBox(height: 14),
                Text(
                  service.isStorePlatform
                      ? 'Eligible trials renew monthly unless canceled. Your trial starts only after you verify your email and confirm in ${service.storeName}.'
                      : 'Eligible 3-day trials renew monthly unless canceled. Verify your email and confirm your offer in the Android or iOS app.',
                  style: const TextStyle(
                    color: muted,
                    fontSize: 13,
                    height: 1.4,
                  ),
                ),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    key: const Key('signup-plan-accessibility'),
                    onPressed: widget.onAccessibility,
                    icon: const Icon(Icons.accessibility_new),
                    label: const Text('Accessibility'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );

  Widget _paid(String tier) {
    final ultra = tier == 'ultra';
    final name = korlixSignupPlanName(tier);
    final id = ultra ? service.ultraProductId : service.proProductId;
    final price = service.renewalPriceFor(id);
    final eligible = service.hasThreeDayTrial(id);
    final unconfirmed = price == null;
    final foreground = ultra ? Colors.white : ink;
    final badge = eligible
        ? '3 days free'
        : unconfirmed
        ? '3 days if eligible'
        : 'Monthly';
    final action = eligible
        ? 'Try $name free'
        : unconfirmed
        ? 'Review $name trial'
        : 'Choose $name';
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      decoration: BoxDecoration(
        color: ultra ? wine : Colors.white,
        gradient: ultra
            ? const LinearGradient(
                colors: [Color(0xff6c102d), Color(0xff9d2947)],
              )
            : null,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: ultra ? wine : const Color(0xffdbc5cc)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            runSpacing: 5,
            children: [
              Text(
                name,
                style: TextStyle(
                  fontSize: 23,
                  color: foreground,
                  fontWeight: FontWeight.w800,
                ),
              ),
              DecoratedBox(
                decoration: BoxDecoration(
                  color: ultra
                      ? const Color(0xff73152f)
                      : const Color(0xfffae9ee),
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(
                    color: ultra
                        ? const Color(0xffd8a5ae)
                        : const Color(0xffefd9df),
                  ),
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 3,
                  ),
                  child: Text(
                    badge,
                    style: TextStyle(
                      fontSize: 12,
                      color: ultra ? Colors.white : wine,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 5),
          Text(
            ultra
                ? 'More Live Convo time with Rici. No ads.'
                : 'Higher AI limits, voice input and PDF export.',
            style: TextStyle(color: ultra ? Colors.white : muted, fontSize: 14),
          ),
          const SizedBox(height: 8),
          Text(
            price == null
                ? 'Renewal price shown before confirmation.'
                : eligible
                ? 'Then $price/month'
                : '$price/month',
            style: TextStyle(color: foreground, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 10),
          FilledButton(
            key: Key('signup-plan-$tier'),
            onPressed: () => widget.onChanged(tier),
            style: FilledButton.styleFrom(
              minimumSize: const Size.fromHeight(48),
              backgroundColor: ultra ? Colors.white : wine,
              foregroundColor: ultra ? wine : Colors.white,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(11),
              ),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    action,
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
                const Icon(Icons.arrow_forward, size: 18),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
