import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../models.dart';
import 'korlix_api.dart';

enum SyncState { local, loading, saved, saving, conflict, uncertain, offline }

/// Owns one account collection at a time. Account changes invalidate all old
/// async work. A missed mutation response is reconciled by reading before retry.
class VanitySync extends ChangeNotifier {
  VanitySync({required this.gateway, required this.storage});
  final VanityGateway gateway;
  final StringStore storage;
  Vanity value = Vanity();
  SyncState status = SyncState.loading;
  String? message;
  String? _userId;
  int _epoch = 0, _version = 0, _revision = 0;
  bool _dirty = false, _disposed = false;
  bool _checking = false;
  bool get checking => _checking;
  Vanity? _attempted;
  Future<void>? _saving;
  Future<void> _localWrites = Future.value();
  String? get userId => _userId;
  int get confirmedVersion => _version;
  bool get canEdit => status != SyncState.loading;
  bool get dirty => _dirty;
  String _key(String? userId) => userId == null
      ? 'esha.vanity.guest.v2'
      : 'esha.vanity.account.$userId.v2';
  bool _current(int epoch, String? userId) =>
      !_disposed && _epoch == epoch && _userId == userId;
  void _notify() {
    if (!_disposed) notifyListeners();
  }

  Future<void> attach(String? userId) async {
    final epoch = ++_epoch;
    _userId = userId;
    value = Vanity();
    _version = 0;
    _revision = 0;
    _dirty = false;
    _attempted = null;
    _saving = null;
    status = SyncState.loading;
    _checking = false;
    message = null;
    _notify();
    Json draft = {};
    try {
      // A quick sign-out and sign-in can overlap a queued local save.
      await _localWrites;
      if (!_current(epoch, userId)) return;
      final stored = await storage.read(_key(userId));
      if (stored != null) draft = object(jsonDecode(stored));
    } catch (_) {
      /* A damaged local draft never replaces a cloud collection. */
    }
    if (!_current(epoch, userId)) return;
    if (userId == null) {
      try {
        if (draft.isNotEmpty) {
          value = Vanity.fromJson(object(draft['state'] ?? draft));
        }
      } catch (_) {
        message = 'The previous guest collection could not be read.';
      }
      status = SyncState.local;
      _notify();
      return;
    }
    // The version belongs to the draft. Advancing it before the two copies
    // agree lets Retry overwrite edits made on a second device.
    if (draft['state'] is Map) {
      try {
        value = Vanity.fromJson(object(draft['state']));
        _dirty = draft['dirty'] == true;
        final base = draft['version'];
        _version = base is int && base >= 0 ? base : -1;
      } catch (_) {
        // Never upload an empty collection on behalf of an unreadable draft.
        _version = -1;
      }
    }
    await _reload(epoch, userId);
  }

  void update(Vanity next) {
    if (!canEdit) return;
    Vanity.fromJson(
      next.toJson(),
    ); // Enforce schema and byte limits at the boundary.
    value = next;
    _revision++;
    _dirty = _userId != null;
    if (!_dirty) status = SyncState.local;
    unawaited(_persist());
    _notify();
    if (_userId != null &&
        ![
          SyncState.conflict,
          SyncState.uncertain,
          SyncState.offline,
        ].contains(status)) {
      unawaited(_drain());
    }
  }

  Future<void> _persist() {
    final epoch = _epoch, user = _userId, key = _key(_userId);
    final payload = jsonEncode({
      'state': value.toJson(),
      'version': _version,
      'dirty': _dirty,
    });
    // A local cache failure must not roll back a confirmed cloud read/write.
    _localWrites = _localWrites.then((_) async {
      try {
        await storage.write(key, payload);
      } catch (_) {
        if (!_current(epoch, user)) return;
        message = 'This device could not save a local copy. Keep Esha open until your changes sync.';
        _notify();
      }
    });
    return _localWrites;
  }

  Future<void> _drain() async {
    if (_saving != null) return _saving;
    final epoch = _epoch, user = _userId;
    if (user == null || _checking || !_dirty) return;
    final operation = () async {
      while (_current(epoch, user) &&
          _dirty &&
          ![
            SyncState.conflict,
            SyncState.uncertain,
            SyncState.offline,
          ].contains(status)) {
        final snapshot = value,
            revision = _revision,
            expectedVersion = _version;
        _attempted = snapshot;
        status = SyncState.saving;
        message = null;
        _notify();
        try {
          final confirmed = await gateway.saveVanity(snapshot, expectedVersion);
          if (!_current(epoch, user)) return;
          _version = confirmed.version;
          _attempted = null;
          if (_revision == revision) _dirty = false;
          status = _dirty ? SyncState.saving : SyncState.saved;
          await _persist();
          if (!_current(epoch, user)) return;
        } catch (error) {
          if (!_current(epoch, user)) return;
          final e = error is EshaException
              ? error
              : const EshaException(
                  'SYNC_UNCERTAIN',
                  'The save could not be confirmed. Your local draft is retained.',
                );
          status = e.code == 'CONFLICT'
              ? SyncState.conflict
              : e.code == 'SYNC_UNCERTAIN' || e.code == 'NETWORK_ERROR'
              ? SyncState.uncertain
              : SyncState.offline;
          message = e.message;
          await _persist();
          if (_current(epoch, user)) _notify();
          return;
        }
        _notify();
      }
    }();
    _saving = operation;
    try {
      await operation;
    } finally {
      if (identical(_saving, operation)) _saving = null;
    }
  }

  Future<void> retry() => _requestReload(replace: false);

  /// Call only after the user explicitly chooses the remote account version.
  Future<void> loadAccountVersion() => _requestReload(replace: true);

  Future<void> _requestReload({required bool replace}) async {
    if (_disposed || _checking || !canEdit) return;
    final epoch = _epoch, user = _userId;
    if (user == null) {
      if (!replace) await _persist();
      return;
    }
    await _reload(epoch, user, replace: replace);
  }

  Future<void> _reload(int epoch, String user, {bool replace = false}) async {
    _checking = true;
    final revision = _revision;
    if (replace) status = SyncState.loading;
    _notify();
    try {
      if (_saving != null) await _saving;
      if (!_current(epoch, user)) return;
      if (replace) status = SyncState.loading;
      final record = await gateway.loadVanity();
      if (!_current(epoch, user)) return;
      final remote = record.state ?? Vanity();
      if ((replace && revision == _revision) ||
          !_dirty ||
          remote.sameAs(value)) {
        value = remote;
        _dirty = false;
      } else if (record.version != _version &&
          (_attempted == null || !remote.sameAs(_attempted!))) {
        // If a write reached the cloud but its response was lost, the
        // matching attempted snapshot is a safe base for subsequent edits.
        status = SyncState.conflict;
        message = 'Your account collection changed on another device. Your draft is safe here. Loading the account version replaces this draft.';
        return;
      }
      _version = record.version;
      _attempted = null;
      status = _dirty ? SyncState.saving : SyncState.saved;
      message = null;
      await _persist();
    } catch (_) {
      if (!_current(epoch, user)) return;
      status = SyncState.offline;
      message = 'Sync could not be confirmed. Your local draft is retained.';
      return;
    } finally {
      if (_current(epoch, user)) {
        _checking = false;
        _notify();
      }
    }
    if (_current(epoch, user) && _dirty) await _drain();
  }

  @override
  void dispose() {
    _disposed = true;
    ++_epoch;
    super.dispose();
  }
}
