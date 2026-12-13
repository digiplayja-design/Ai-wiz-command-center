import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import 'models.dart';
import 'services/korlix_api.dart';
import 'services/purchases.dart';
import 'services/selfie.dart';
import 'services/vanity_sync.dart';
import 'voice_controller.dart';

class ChatTurn {
  const ChatTurn(
    this.role,
    this.content, {
    this.requestId,
    this.prompt,
    this.products = const [],
  });
  final List<Product> products;
  final String role, content;
  final String? requestId, prompt;
  bool _isHighSurrogate(int unit) => unit >= 0xd800 && unit <= 0xdbff;
  Json toJson() => {
    'role': role,
    'content': content.length > 1500
        ? content.substring(
            0,
            _isHighSurrogate(content.codeUnitAt(1499)) ? 1499 : 1500,
          )
        : content,
  };
}

const eshaReportReasons = [
  'Unsafe advice',
  'Offensive or hateful',
  'Sexual or inappropriate',
  'Incorrect or misleading',
  'Other',
];

class AnswerReportEvidence {
  const AnswerReportEvidence({
    required this.answer,
    required this.question,
    required this.shortened,
  });
  final String answer, question;
  final bool shortened;
}

String _reportExcerpt(String value, int maximumEncodedBytes) {
  if (utf8.encode(jsonEncode(value)).length <= maximumEncodedBytes) {
    return value;
  }
  final runes = value.runes.toList();
  var low = 0, high = runes.length;
  while (low < high) {
    final midpoint = (low + high + 1) ~/ 2;
    final candidate = String.fromCharCodes(runes.take(midpoint));
    if (utf8.encode(jsonEncode(candidate)).length <= maximumEncodedBytes) {
      low = midpoint;
    } else {
      high = midpoint - 1;
    }
  }
  return String.fromCharCodes(runes.take(low));
}

enum SignupOutcome { signedIn, confirmationRequired }

class EshaController extends ChangeNotifier {
  EshaController({
    required this.catalog,
    required this.api,
    required this.sync,
    required this.purchases,
    EshaVoiceController? voiceController,
    SelfiePhotoService? selfieService,
  }) {
    selfie = SelfieStudioController(service: selfieService);
    selfie.addListener(_selfieChanged);
    voice =
        voiceController ?? EshaVoiceController(api: api, purchases: purchases);
    voice.addListener(_changed);
    sync.addListener(_changed);
    purchases.addListener(_changed);
    api.onSessionInvalidated = () {
      unawaited(_accountLost());
    };
  }
  final Catalog catalog;
  final KorlixApi api;
  final VanitySync sync;
  final EshaPurchases purchases;
  late final EshaVoiceController voice;
  late final SelfieStudioController selfie;
  bool initializing = true,
      authBusy = false,
      chatBusy = false,
      _disposed = false;
  String? authError, chatError, notice;
  List<ChatTurn> chat = [];
  Json? _pendingConsultation;
  String? _aiConsentUser;
  final Set<ChatTurn> _reporting = {};
  final Map<ChatTurn, String> _reportReceipts = {};
  int _accountEpoch = 0;
  int get accountEpoch => _accountEpoch;
  AuthSession? get session => api.session;
  Vanity get vanity => sync.value;
  bool get hasAppAccess => purchases.hasAppAccess;
  bool get canEditCollection =>
      !_disposed &&
      !initializing &&
      !authBusy &&
      hasAppAccess &&
      sync.userId == session?.userId &&
      sync.canEdit;
  Recommendation get recommendation => recommend(catalog, vanity);
  bool get hasPendingQuestion => _pendingConsultation != null;
  String? get pendingQuestion => _pendingConsultation?['question'] as String?;
  bool get aiSharingConsented =>
      api.session != null && _aiConsentUser == api.session!.userId;
  bool get pendingUsesPreferences =>
      _pendingConsultation?['preferences'] is Map;
  String? reportReceiptFor(ChatTurn turn) => _reportReceipts[turn];
  bool isReporting(ChatTurn turn) => _reporting.contains(turn);

  void setAiSharingConsent(bool allow) {
    _aiConsentUser = allow ? api.session?.userId : null;
    if (!allow) {
      chatError =
          'Sharing with OpenAI is off. New questions and retries are paused.';
    } else if (aiSharingConsented) {
      chatError = null;
    }
    _changed();
  }

  void _resetAccountPrivacy() {
    notice = null;
    selfie.removePhoto();
    voice.setAudioConsent(false);
    _aiConsentUser = null;
    _reporting.clear();
    _reportReceipts.clear();
  }

  bool _maySendToAi() {
    if (aiSharingConsented) return true;
    chatError = 'Choose whether to share your question and recent conversation with OpenAI before asking Esha or retrying.';
    _changed();
    return false;
  }

  String _pendingKey(String userId) => 'esha.consultation.pending.$userId';
  void _selfieChanged() {
    if (!_disposed) notifyListeners();
  }

  void _changed() {
    if (!_disposed) {
      selfie.updateAccess(
        ownerId: session?.userId,
        accountEpoch: _accountEpoch,
        allowed: hasAppAccess && !authBusy && !initializing,
      );
      notifyListeners();
    }
  }

  bool _requireAppAccess({bool consultation = false}) {
    if (hasAppAccess) return true;
    if (consultation) {
      chatError = purchases.accessMessage;
    } else {
      notice = purchases.accessMessage;
    }
    _changed();
    return false;
  }

  Future<void> initialize() async {
    unawaited(selfie.initialize());
    try {
      await sync.attach(null);
      await api.restoreSession();
      if (api.session != null) {
        await sync.attach(api.session!.userId);
        await _restorePending();
      }
    } catch (e) {
      notice = e is EshaException ? e.message : 'Connect and sign in to verify your Esha membership. Your saved collection is kept.';
    }
    initializing = false;
    _changed();
    await purchases.initialize();
  }

  Future<void> _restorePending() async {
    final user = api.session?.userId, epoch = _accountEpoch;
    if (user == null) return;
    try {
      final stored = await api.secureStorage.read(_pendingKey(user));
      if (stored == null ||
          user != api.session?.userId ||
          epoch != _accountEpoch) {
        return;
      }
      final pending = object(jsonDecode(stored));
      if (pending['requestId'] is String && pending['question'] is String) {
        _pendingConsultation = pending;
        chatError = 'A previous reply was not confirmed. Retry that question to retrieve its result safely.';
      }
    } catch (_) {
      /* A pending request is never replayed automatically. */
    }
  }

  Future<bool> signIn(String email, String password) async {
    if (authBusy) return false;
    final epoch = ++_accountEpoch;
    _resetAccountPrivacy();
    authBusy = true;
    authError = null;
    chat = [];
    _pendingConsultation = null;
    chatError = null;
    chatBusy = false;
    unawaited(sync.attach(null));
    _changed();
    try {
      final result = await api.signIn(email, password);
      if (epoch != _accountEpoch) return false;
      purchases.accountChanged();
      await sync.attach(result.userId);
      await _restorePending();
      if (epoch != _accountEpoch) return false;
      return true;
    } catch (e) {
      if (epoch == _accountEpoch) {
        authError = e is EshaException
            ? e.message
            : 'Korlix sign-in could not be completed.';
      }
      return false;
    } finally {
      if (epoch == _accountEpoch) {
        authBusy = false;
        _changed();
      }
    }
  }

  Future<SignupOutcome?> signUp(
    String email,
    String password, {
    required String ageBand,
    required bool termsAccepted,
    required bool privacyAcknowledged,
    required bool parentPermission,
  }) async {
    if (authBusy) return null;
    final epoch = ++_accountEpoch;
    _resetAccountPrivacy();
    authBusy = true;
    authError = null;
    chat = [];
    _pendingConsultation = null;
    chatError = null;
    chatBusy = false;
    unawaited(sync.attach(null));
    _changed();
    try {
      final result = await api.signUp(
        email,
        password,
        ageBand: ageBand,
        termsAccepted: termsAccepted,
        privacyAcknowledged: privacyAcknowledged,
        parentPermission: parentPermission,
      );
      if (epoch != _accountEpoch) return null;
      if (result == null) return SignupOutcome.confirmationRequired;
      purchases.accountChanged();
      await sync.attach(result.userId);
      await _restorePending();
      if (epoch != _accountEpoch) return null;
      return SignupOutcome.signedIn;
    } catch (e) {
      if (epoch == _accountEpoch) {
        authError = e is EshaException ? e.message : 'The account request could not be confirmed. Check your email or try signing in.';
      }
      return null;
    } finally {
      if (epoch == _accountEpoch) {
        authBusy = false;
        _changed();
      }
    }
  }

  Future<void> signOut() async {
    final epoch = ++_accountEpoch;
    authBusy = true;
    _resetAccountPrivacy();
    chat = [];
    chatError = null;
    _pendingConsultation = null;
    chatBusy = false;
    authError = null;
    // Turn off audio and send the account-bound stop before discarding auth.
    await voice.stop();
    if (_disposed || epoch != _accountEpoch) return;
    final closing = api.signOut();
    authBusy = false;
    purchases.accountChanged();
    unawaited(sync.attach(null));
    _changed();
    try {
      await closing;
    } catch (e) {
      if (_disposed || epoch != _accountEpoch) return;
      notice = e is EshaException
          ? e.message
          : 'Signed out locally. Remote closure could not be confirmed.';
      _changed();
    }
  }

  Future<void> _accountLost() async {
    final epoch = ++_accountEpoch;
    // This transition owns cancellation; an older auth future must not clear a
    // newer request's busy state when its epoch-guarded finally runs.
    authBusy = false;
    _resetAccountPrivacy();
    chat = [];
    _pendingConsultation = null;
    chatBusy = false;
    chatError = null;
    purchases.accountChanged();
    await sync.attach(null);
    if (_disposed || epoch != _accountEpoch) return;
    notice = 'Your Korlix session ended. Sign in again to sync your account collection.';
    _changed();
  }

  void clearNotice() {
    notice = null;
    _changed();
  }

  void toggleFavorite(Product product) {
    if (!_requireAppAccess()) return;
    final values = [...vanity.favorites];
    values.contains(product.id)
        ? values.remove(product.id)
        : values.add(product.id);
    if (values.length > 100) return;
    sync.update(vanity.copyWith(favorites: values));
  }

  void toggleOwned(Product product) {
    if (!_requireAppAccess()) return;
    final values = [...vanity.owned];
    values.contains(product.id)
        ? values.remove(product.id)
        : values.add(product.id);
    if (values.length > 100) return;
    sync.update(vanity.copyWith(owned: values));
  }

  void setPreferences(BeautyPreferences prefs) {
    if (!_requireAppAccess()) return;
    sync.update(vanity.copyWith(prefs: prefs));
  }

  bool get canEditProfile =>
      !_disposed &&
      !initializing &&
      !authBusy &&
      sync.canEdit &&
      sync.userId == session?.userId;

  void setProfile(BeautyProfile profile) {
    if (canEditProfile) sync.update(vanity.copyWith(beautyProfile: profile));
  }

  void setStudio(StudioLook look) {
    if (_disposed ||
        authBusy ||
        initializing ||
        !_requireAppAccess() ||
        !sync.canEdit) {
      return;
    }
    final current = vanity.studio;
    if (!look.sameStyle(current)) {
      // Keep the saved ID and intensity off the live style. Later edits
      // should leave the strength slider where the user last set it.
      final style = StudioLook(
        shade: look.shade,
        finish: look.finish,
        lashes: look.lashes,
      );
      sync.update(vanity.copyWith(studio: style));
    }
    if (look.id.isNotEmpty && look.strength != null) {
      selfie.restoreStrength(look.strength!);
    }
    // Selecting a look expresses preview intent, including reselecting the
    // same shade while comparing Original. Only ready, aligned photos can show it.
    if (selfie.canTryOn && !selfie.busy) selfie.setShowOriginal(false);
  }

  bool saveRoutine() {
    if (!_requireAppAccess()) return false;
    final result = recommendation;
    if (!result.complete || !canEditCollection) return false;
    final saved = SavedRoutine(
      id: const Uuid().v4(),
      name: goals[vanity.prefs.goal]!.title,
      ids: result.items.map((p) => p.id).toList(),
      costCents: result.costCents,
      createdAt: DateTime.now().toUtc().toIso8601String(),
      prefs: vanity.prefs,
      ownedAtSave: [...vanity.owned],
      items: result.items
          .map(
            (p) => {
              'id': p.id,
              'name': p.name,
              'brand': p.brand,
              'sourceUrl': p.sourceUrl,
              'priceCents': p.priceCents,
            },
          )
          .toList(),
    );
    if (vanity.routines.any(saved.sameEdit)) return true;
    if (vanity.routines.length >= 30) {
      notice = 'My Vanity holds 30 edits. Remove one to save another.';
      _changed();
      return false;
    }
    sync.update(vanity.copyWith(routines: [saved, ...vanity.routines]));
    return true;
  }

  void deleteRoutine(String id) {
    if (!_requireAppAccess()) return;
    sync.update(
      vanity.copyWith(
        routines: vanity.routines.where((r) => r.id != id).toList(),
      ),
    );
  }

  bool saveLook() {
    if (!_requireAppAccess() || !canEditCollection) return false;
    final saved = vanity.studio.copyWith(
      id: const Uuid().v4(),
      strength: (selfie.intensity * 100).round(),
    );
    if (vanity.looks.any(
      (look) => saved.sameStyle(look) && saved.strength == look.strength,
    )) {
      return true;
    }
    if (vanity.looks.length >= 50) {
      notice = 'My Vanity holds 50 looks. Remove one to save another.';
      _changed();
      return false;
    }
    sync.update(vanity.copyWith(looks: [saved, ...vanity.looks]));
    return true;
  }

  void deleteLook(String id) {
    if (!_requireAppAccess()) return;
    sync.update(
      vanity.copyWith(looks: vanity.looks.where((l) => l.id != id).toList()),
    );
  }

  Future<void> ask(String question) async {
    if (chatBusy) return;
    if (_pendingConsultation != null) {
      chatError = 'Resolve your previous question before sending a new one.';
      _changed();
      return;
    }
    if (api.session == null) {
      chatError = 'Sign in to ask Esha a live beauty question.';
      _changed();
      return;
    }
    if (!_maySendToAi()) return;
    final text = question.trim();
    if (text.isEmpty || text.length > 3000) {
      chatError = text.isEmpty
          ? 'Type your question first.'
          : 'Please shorten your question. Some emoji count as two characters.';
      _changed();
      return;
    }
    if (!purchases.canConsult) {
      chatError = 'Check your Esha membership and available consultation allowance first.';
      _changed();
      return;
    }
    final prefs = vanity.prefs;
    _pendingConsultation = {
      'requestId': const Uuid().v4(),
      'question': text,
      'history': chat
          .skip(chat.length > 10 ? chat.length - 10 : 0)
          .map((t) => t.toJson())
          .toList(),
      if (vanity.beautyProfile.shareWithEsha)
        'preferences': {
          ...prefs.toJson(),
          'undertone': vanity.beautyProfile.undertone,
          'ownedProductIds': vanity.owned.take(12).toList(),
          'selectedProductIds': recommendation.items
              .map((p) => p.id)
              .take(12)
              .toList(),
        },
    };
    await retryQuestion();
  }

  /// Forget only this account's local retry. Never send or cancel a request.
  Future<bool> discardPendingQuestion() async {
    if (chatBusy || !hasPendingQuestion || session == null) return false;
    final owner = api.owner(), epoch = _accountEpoch;
    bool current() =>
        !_disposed && api.isOwner(owner) && epoch == _accountEpoch;
    chatBusy = true;
    _changed();
    try {
      await api.secureStorage.remove(_pendingKey(owner.userId));
      if (!current()) return false;
      _pendingConsultation = null;
      chatError = null;
      return true;
    } catch (_) {
      if (current()) {
        chatError = 'Esha could not remove the saved question. Try again.';
      }
      return false;
    } finally {
      if (current()) {
        chatBusy = false;
        _changed();
      }
    }
  }

  void clearChat() {
    if (chatBusy || hasPendingQuestion || _disposed) return;
    chat = [];
    chatError = null;
    _reportReceipts.clear();
    _changed();
  }

  Future<void> _finishQuestion(OwnerSnapshot owner, int epoch) async {
    _pendingConsultation = null;
    try {
      await api.secureStorage.remove(_pendingKey(owner.userId));
    } catch (_) {
      if (api.isOwner(owner) && epoch == _accountEpoch) {
        chatError = 'Esha could not clear the saved retry from this device. It may reappear when you sign in. Nothing will be resent automatically.';
      }
    }
  }

  Future<void> retryQuestion() async {
    if (chatBusy || _pendingConsultation == null || api.session == null) return;
    // A replay can retrieve a response already charged to the last available
    // consultation. Require app entitlement, not a second remaining allowance.
    if (!_requireAppAccess(consultation: true)) return;
    if (!_maySendToAi()) return;
    if (pendingUsesPreferences && !vanity.beautyProfile.shareWithEsha) {
      chatError = 'This saved question includes preferences you shared earlier. To retry its unchanged request, allow preference sharing in your profile first.';
      _changed();
      return;
    }
    final snapshot = api.owner(),
        epoch = _accountEpoch,
        request = _pendingConsultation!;
    chatBusy = true;
    chatError = null;
    _changed();
    try {
      // Persist the exact idempotency body before dispatch. A restart can recover
      // the same request; tokens and the pending question remain in secure storage.
      await api.secureStorage.write(
        _pendingKey(snapshot.userId),
        jsonEncode(request),
      );
      api.verifyOwner(snapshot);
      if (!hasAppAccess) {
        throw EshaException(
          'MEMBERSHIP_VERIFICATION_REQUIRED',
          purchases.accessMessage,
        );
      }
      if (!aiSharingConsented) {
        throw const EshaException(
          'AI_CONSENT_REQUIRED',
          'Sharing with OpenAI is off. Your question remains paused.',
        );
      }
      if (request['preferences'] is Map &&
          !vanity.beautyProfile.shareWithEsha) {
        throw const EshaException(
          'AI_PREFERENCES_PAUSED',
          'Preference sharing is off. This saved question remains paused.',
        );
      }
      final result = await api.consult(request);
      api.verifyOwner(snapshot);
      if (epoch != _accountEpoch) return;
      final answer = result['answer'];
      if (answer is! String ||
          answer.trim().isEmpty ||
          result['requestId'] != request['requestId']) {
        throw const EshaException(
          'RESPONSE_UNCONFIRMED',
          'The reply could not be confirmed. Retry this question to check its result.',
        );
      }
      chat = [
        ...chat,
        ChatTurn('user', request['question'] as String),
        ChatTurn(
          'assistant',
          answer,
          requestId: request['requestId'] as String,
          prompt: request['question'] as String,
          products: strings(result['productIds'])
              .take(12)
              .toSet()
              .map(catalog.byId)
              .whereType<Product>()
              .toList(growable: false),
        ),
      ];
      if (chat.length > 30) chat = chat.sublist(chat.length - 30);
      purchases.applyAllowance(object(result['usage']));
      await _finishQuestion(snapshot, epoch);
    } catch (e) {
      if (!api.isOwner(snapshot) || epoch != _accountEpoch) return;
      final error = e is EshaException
          ? e
          : const EshaException(
              'NETWORK_ERROR',
              'The reply could not be confirmed.',
            );
      if (error.code == 'request_finished' ||
          error.code == 'invalid_request' ||
          error.status == 402 ||
          error.status == 403 ||
          error.status == 413 ||
          error.code == 'consultation_input_too_long') {
        chatError =
            error.status == 413 || error.code == 'consultation_input_too_long'
            ? 'Try a shorter question or start a new chat to reduce the conversation length.'
            : error.code == 'request_finished'
            ? 'That request finished without an available reply. You can send a new question when you are ready.'
            : error.message;
        await _finishQuestion(snapshot, epoch);
      } else if (error.code == 'idempotency_mismatch') {
        chatError = 'The saved request does not match the server copy. Refresh membership and contact Korlix support before resending.';
      } else {
        chatError = error.code == 'request_in_progress'
            ? 'Esha is still preparing this answer. Retry this same question shortly; its request ID is preserved.'
            : '${error.message} Retry this same question to check its result without creating another request.';
      }
    } finally {
      if (api.isOwner(snapshot) && epoch == _accountEpoch) {
        chatBusy = false;
        _changed();
      }
    }
  }

  AnswerReportEvidence reportEvidence(ChatTurn turn) {
    if (turn.role != 'assistant' ||
        !chat.contains(turn) ||
        turn.requestId == null ||
        turn.prompt == null) {
      throw const EshaException(
        'REPORT_UNAVAILABLE',
        'This answer is no longer available in the current account conversation.',
      );
    }
    // Leave room within the shared report endpoint's 32 KiB limit for the
    // user-selected details and server-supplied account/device metadata.
    final answer = _reportExcerpt(turn.content, 20000);
    final question = _reportExcerpt(turn.prompt!, 4000);
    return AnswerReportEvidence(
      answer: answer,
      question: question,
      shortened: answer != turn.content || question != turn.prompt,
    );
  }

  Future<String> reportAnswer(
    ChatTurn turn, {
    required String reason,
    required String details,
  }) async {
    final snapshot = api.owner(), evidence = reportEvidence(turn);
    if (!eshaReportReasons.contains(reason)) {
      throw const EshaException('REPORT_REASON', 'Choose a report reason.');
    }
    final notes = details.trim();
    if (utf8.encode(jsonEncode(notes)).length > 2000) {
      throw const EshaException(
        'REPORT_TOO_LARGE',
        'Please shorten the report details and try again.',
      );
    }
    final existing = _reportReceipts[turn];
    if (existing != null) return existing;
    if (!_reporting.add(turn)) {
      throw const EshaException('REPORT_PENDING', 'This report is being sent.');
    }
    _changed();
    try {
      final result = await api.reportOutput({
        'appArea': 'esha_by_korlix',
        'contentType': 'text',
        'contentId': turn.requestId,
        'outputSummary': evidence.answer,
        'prompt': evidence.question,
        'reason': reason,
        'details': notes,
        'appVersion': '1.0.1+8',
        'platform': api.platform,
      });
      api.verifyOwner(snapshot);
      final receipt = result['reportId'];
      if (result['ok'] != true ||
          receipt is! String ||
          !RegExp(r'^korlix_report_[A-Za-z0-9-]{1,100}$').hasMatch(receipt)) {
        throw const EshaException(
          'REPORT_UNCONFIRMED',
          'The service did not confirm a report reference. Your report may have arrived; contact support before resending.',
        );
      }
      _reportReceipts[turn] = receipt;
      return receipt;
    } finally {
      _reporting.remove(turn);
      _changed();
    }
  }

  Future<String> requestDeletion() async {
    final snapshot = api.owner();
    final result = await api.requestAccountDeletion(
      'Requested from Esha by Korlix native account settings',
    );
    api.verifyOwner(snapshot);
    if (result['success'] != true) {
      throw const EshaException(
        'DELETE_UNCONFIRMED',
        'The account-deletion request was not confirmed. Please retry later.',
      );
    }
    return 'Your Korlix account-deletion request was received. Manage any store subscription separately to stop future renewals.';
  }

  @override
  void dispose() {
    _disposed = true;
    ++_accountEpoch;
    sync.removeListener(_changed);
    purchases.removeListener(_changed);
    voice.removeListener(_changed);
    selfie.removeListener(_selfieChanged);
    selfie.dispose();
    voice.dispose();
    sync.dispose();
    purchases.dispose();
    api.dispose();
    super.dispose();
  }
}
