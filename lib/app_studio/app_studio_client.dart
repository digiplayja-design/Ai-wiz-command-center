import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'package:flutter/foundation.dart';
import 'package:ai_wiz_command_center/auth/korlix_http.dart' as http;

String appRequestKey() {
  final random = Random.secure();
  final b = List<int>.generate(16, (_) => random.nextInt(256));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  final s = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${s.substring(0, 8)}-${s.substring(8, 12)}-${s.substring(12, 16)}-${s.substring(16, 20)}-${s.substring(20)}';
}

class AppStudioException implements Exception {
  const AppStudioException(this.message, [this.status = 0]);
  final String message;
  final int status;
  @override
  String toString() => message;
}

class StudioReference {
  const StudioReference(this.name, this.bytes, this.video);
  final String name;
  final Uint8List bytes;
  final bool video;
}

class AppStudioClient {
  bool advanced = false;
  AppStudioClient({
    required this.backendBaseUrl,
    required this.headersBuilder,
    http.Client? client,
    this.sessionChanges,
  }) : _http = client ?? http.createClient(),
       _ownsClient = client == null {
    _scope = _readScope();
    sessionChanges?.addListener(_checkSession);
  }
  final String backendBaseUrl;
  final Map<String, String> Function() headersBuilder;
  final http.Client _http;
  final bool _ownsClient;
  final Listenable? sessionChanges;
  String? _scope;
  bool _closed = false, _changed = false;
  VoidCallback? onAccessDenied;
  final Set<VoidCallback> _accessListeners = {};
  bool get sessionChanged => _closed || _changed;
  void addAccessDeniedListener(VoidCallback listener) =>
      _accessListeners.add(listener);
  void removeAccessDeniedListener(VoidCallback listener) =>
      _accessListeners.remove(listener);
  void _deny() {
    onAccessDenied?.call();
    for (final listener in List<VoidCallback>.from(_accessListeners)) {
      listener();
    }
  }

  String? _readScope([Map<String, String>? headers]) {
    try {
      final value = (headers ?? headersBuilder()).entries
          .firstWhere((e) => e.key.toLowerCase() == 'authorization')
          .value;
      final payload = value.split(' ').last.split('.')[1];
      final c = jsonDecode(
        utf8.decode(base64Url.decode(base64Url.normalize(payload))),
      );
      final scope = [c['iss'], c['sub'], c['session_id']];
      if (scope.any((v) => v is! String || v.isEmpty)) return null;
      return jsonEncode(scope);
    } catch (_) {
      return null;
    }
  }

  void _checkSession() {
    if (!_closed &&
        !_changed &&
        sessionChanges != null &&
        (_scope == null || _scope != _readScope())) {
      _changed = true;
      _deny();
    }
  }

  void _guard([Map<String, String>? headers]) {
    if (_closed) {
      throw const AppStudioException('Reopen App Studio to continue.');
    }
    _checkSession();
    if (!_changed &&
        sessionChanges != null &&
        headers != null &&
        _scope != _readScope(headers)) {
      _changed = true;
      _deny();
    }
    if (_changed) {
      throw const AppStudioException(
        'Sign in again and reopen App Studio.',
        401,
      );
    }
  }

  void dispose() {
    if (_closed) return;
    _closed = true;
    sessionChanges?.removeListener(_checkSession);
    onAccessDenied = null;
    _accessListeners.clear();
    if (_ownsClient) _http.close();
  }

  Uri _uri(String path) => Uri.parse(
    '${backendBaseUrl.replaceFirst(RegExp(r'/+$'), '')}/api/app-studio$path',
  );
  Future<http.Response> _send(http.BaseRequest request) async {
    try {
      _guard(request.headers);
      final response = await _http
          .send(request)
          .then(http.Response.fromStream)
          .timeout(const Duration(seconds: 70));
      _guard();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        if (response.statusCode == 401) {
          _changed = true;
          _deny();
        }
        String? error;
        try {
          error = (jsonDecode(response.body) as Map)['error']?.toString();
        } catch (_) {}
        throw AppStudioException(
          error ??
              'App Studio could not finish this request. Refresh and try again.',
          response.statusCode,
        );
      }
      return response;
    } on TimeoutException {
      _guard();
      throw const AppStudioException(
        'This is taking longer than expected. Refresh to check whether it finished before retrying.',
      );
    } on http.ClientException {
      _guard();
      throw const AppStudioException(
        'Check your connection, then refresh your App Studio.',
      );
    }
  }

  Map<String, dynamic> _json(http.Response response) {
    try {
      return Map<String, dynamic>.from(jsonDecode(response.body) as Map);
    } catch (_) {
      throw const AppStudioException(
        'The App Studio returned an unreadable response. Refresh and try again.',
      );
    }
  }

  Future<Map<String, dynamic>> _request(
    String method,
    String path, [
    Map<String, dynamic>? body,
  ]) async {
    final r = http.Request(method, _uri(path))
      ..headers.addAll({
        ...headersBuilder(),
        'Content-Type': 'application/json',
      });
    if (body != null) r.body = jsonEncode(body);
    return _json(await _send(r));
  }

  Map<String, dynamic> project(dynamic v) {
    if (v is! Map ||
        v['id'] is! String ||
        v['version'] is! int ||
        v['brief'] is! Map ||
        v['spec'] is! Map) {
      throw const AppStudioException(
        'The saved project was not confirmed. Refresh before retrying.',
      );
    }
    return Map<String, dynamic>.from(v);
  }

  Future<List<Map<String, dynamic>>> list() async {
    final r = await _request('GET', '');
    advanced = (r['version'] as int? ?? 1) >= 3;
    if (r['projects'] is! List) {
      throw const AppStudioException('Your projects could not be loaded.');
    }
    return (r['projects'] as List)
        .map((x) => Map<String, dynamic>.from(x as Map))
        .toList();
  }

  Future<Map<String, dynamic>> create(Map<String, dynamic> body) async =>
      project((await _request('POST', '/projects', body))['project']);
  Future<Map<String, dynamic>> open(String id) async {
    final r = await _request('GET', '/projects/$id');
    project(r['project']);
    if (r['project']['id'] != id ||
        r['versions'] is! List ||
        (r['previewHtml'] != null && r['previewHtml'] is! String)) {
      throw const AppStudioException('Project response was incomplete.');
    }
    return r;
  }

  Future<Map<String, dynamic>> build(
    String id,
    Map<String, dynamic> body,
  ) async {
    final data = Map<String, dynamic>.of(body);
    final reference = data.remove('_reference') as StudioReference?;
    if (!advanced &&
        (reference != null || (body['mode'] ?? 'quick') != 'quick')) {
      throw const AppStudioException(
        'Refresh App Studio to check for the latest builder.',
        409,
      );
    }
    final Map<String, dynamic> r;
    if (reference == null) {
      r = await _request('POST', '/projects/$id/build', data);
    } else {
      final req = http.MultipartRequest('POST', _uri('/projects/$id/build'));
      req.headers.addAll(headersBuilder());
      req.headers.removeWhere((k, v) => k.toLowerCase() == 'content-type');
      req.fields['request'] = jsonEncode(data);
      req.files.add(
        http.MultipartFile.fromBytes(
          'reference',
          reference.bytes,
          filename: reference.video ? 'reference.mp4' : 'sketch.image',
        ),
      );
      r = _json(await _send(req));
    }
    if (r['run'] is! Map ||
        r['run']['id'] != body['request_key'] ||
        r['run']['projectId'] != id) {
      throw const AppStudioException(
        'Build acknowledgement was not confirmed. Refresh your project.',
      );
    }
    return Map<String, dynamic>.from(r['run']);
  }

  Future<Map<String, dynamic>> style(
    String id,
    Map<String, dynamic> body,
  ) async =>
      project((await _request('PUT', '/projects/$id/style', body))['project']);
  Future<Map<String, dynamic>> restore(
    String id,
    Map<String, dynamic> body,
  ) async => project(
    (await _request('POST', '/projects/$id/restore', body))['project'],
  );
  Future<void> remove(String id) async {
    final r = await _request('DELETE', '/projects/$id', {'confirmed': true});
    if (r['removed'] != true) {
      throw const AppStudioException(
        'Removal was not confirmed. Refresh your projects.',
      );
    }
  }

  Future<Map<String, dynamic>> cancelRun(String id) =>
      _request('POST', '/runs/$id/cancel', {'confirmed': true});
  Future<Map<String, dynamic>> connections(
    String id, [
    Map<String, dynamic>? save,
  ]) =>
      _request(save == null ? 'GET' : 'PUT', '/projects/$id/connections', save);
  Future<Map<String, dynamic>> records(String id, String section) =>
      _request('GET', '/projects/$id/records/$section');
  Future<Map<String, dynamic>> putRecord(
    String id,
    String section,
    Map<String, dynamic> body,
  ) => _request('POST', '/projects/$id/records/$section', body);
  Future<Map<String, dynamic>> removeRecord(
    String id,
    String section,
    String row,
    int design,
    int version,
  ) => _request('DELETE', '/projects/$id/records/$section/$row', {
    'design': design,
    'version': version,
    'confirmed': true,
  });
  Future<List<Map<String, dynamic>>> source(
    String type, {
    String? business,
  }) async {
    final month = DateTime.now().toIso8601String().substring(0, 7);
    final (path, key) = switch (type) {
      'CRM' => ('contacts', 'contacts'),
      'Inventory' => ('inventory/search', 'items'),
      '2MEETU' => ('scheduling', 'events'),
      'Bookkeeping' when business == null => (
        'bookkeeping/businesses',
        'businesses',
      ),
      'Bookkeeping' when RegExp(r'^[a-fA-F0-9-]{36}$').hasMatch(business!) => (
        'bookkeeping/businesses/$business/overview?month=$month',
        'entries',
      ),
      _ => throw const AppStudioException('Choose a valid KORLIX source.'),
    };
    final req = http.Request('GET', _uri('').resolve('/api/$path'))
      ..headers.addAll(headersBuilder());
    final data = _json(await _send(req));
    if (data[key] is! List) {
      throw const AppStudioException('This source could not be opened.');
    }
    return (data[key] as List)
        .whereType<Map>()
        .map((m) => Map<String, dynamic>.from(m))
        .toList();
  }

  Future<List<int>> release(String id, int version) =>
      _zip('/projects/$id/release?version=$version');
  Future<List<int>> export(String id) => _zip('/projects/$id/export');
  Future<List<int>> _zip(String path) async {
    final r = http.Request('GET', _uri(path))..headers.addAll(headersBuilder());
    final response = await _send(r), b = response.bodyBytes;
    if (!response.headers['content-type'].toString().contains(
          'application/zip',
        ) ||
        b.length < 22 ||
        b.length > 2000000 ||
        b[0] != 80 ||
        b[1] != 75) {
      throw const AppStudioException(
        'The app download was incomplete. Please try again.',
      );
    }
    return b;
  }

  Map<String, dynamic> _portal(dynamic value, [String? expected]) {
    if (value is! Map ||
        value['id'] is! String ||
        value['name'] is! String ||
        value['published'] is! bool ||
        value['version'] is! int ||
        (expected != null && value['id'] != expected)) {
      throw const AppStudioException(
        'The portal response was incomplete. Refresh before continuing.',
      );
    }
    return Map<String, dynamic>.from(value);
  }

  Future<Map<String, dynamic>> portalSetup(String projectId) async {
    final result = await _request('GET', '/projects/$projectId/portal');
    if (result['portal'] != null) _portal(result['portal'], projectId);
    if (result['members'] is! List || result['invites'] is! List) {
      throw const AppStudioException('Your portal setup could not be loaded.');
    }
    return result;
  }

  Future<Map<String, dynamic>> savePortal(
    String projectId,
    Map<String, dynamic> body,
  ) async {
    final result = await _request('PUT', '/projects/$projectId/portal', body);
    _portal(result['portal'], projectId);
    return result;
  }

  Future<List<Map<String, dynamic>>> portals() async {
    final result = await _request('GET', '/portals');
    if (result['portals'] is! List) {
      throw const AppStudioException('Your portals could not be loaded.');
    }
    return (result['portals'] as List).map((value) => _portal(value)).toList();
  }

  Future<Map<String, dynamic>> portal(String id) async {
    final result = await _request('GET', '/portals/$id');
    _portal(result['portal'], id);
    return result;
  }

  Future<Map<String, dynamic>> joinPortal(
    String code, {
    String? portalId,
  }) async {
    final result = await _request('POST', '/portals/join', {
      'code': code,
      'portal_id': ?portalId,
      'confirmed': true,
    });
    _portal(result['portal'], portalId);
    return result;
  }

  Future<Map<String, dynamic>> invitePortal(
    String id,
    Map<String, dynamic> body,
  ) async {
    final result = await _request('POST', '/portals/$id/invites', body);
    final join = Uri.tryParse(result['join_url']?.toString() ?? '');
    if (result['invite'] is! Map ||
        result['invite']['id'] is! String ||
        result['invite']['role'] != body['role'] ||
        result['invite']['email'] != body['email'] ||
        !RegExp(
          r'^[A-Za-z0-9_-]{43}$',
        ).hasMatch(result['code']?.toString() ?? '') ||
        join == null ||
        join.scheme != 'https' ||
        join.userInfo.isNotEmpty ||
        join.queryParameters['app_portal'] != id ||
        join.fragment != 'invite=${result['code']}') {
      throw const AppStudioException(
        'The invitation could not be confirmed. Refresh your invitations before creating another.',
      );
    }
    return result;
  }

  Future<void> revokePortalInvite(String id, String inviteId) async {
    final result = await _request('DELETE', '/portals/$id/invites/$inviteId', {
      'confirmed': true,
    });
    if (result['revoked'] != true) {
      throw const AppStudioException(
        'Revocation was not confirmed. Refresh your portal.',
      );
    }
  }

  Future<void> removePortalMember(String id, String memberId) async {
    final result = await _request('DELETE', '/portals/$id/members/$memberId', {
      'confirmed': true,
    });
    if (result['removed'] != true) {
      throw const AppStudioException(
        'Removal was not confirmed. Refresh your portal.',
      );
    }
  }

  Future<Uri> launchPortal(String id) async {
    final result = await _request('POST', '/portals/$id/session', {
      'confirmed': true,
    });
    final url = Uri.tryParse(result['launch_url']?.toString() ?? '');
    final backend = Uri.parse(backendBaseUrl);
    if (url == null ||
        url.scheme != 'https' ||
        url.userInfo.isNotEmpty ||
        url.origin != backend.origin ||
        (url.path != '/portals/$id' && url.path != '/portals/$id/') ||
        url.hasQuery ||
        !RegExp(r'^launch=[A-Za-z0-9_-]{43}$').hasMatch(url.fragment)) {
      throw const AppStudioException(
        'The secure portal link was not confirmed. Refresh and try again.',
      );
    }
    return url;
  }
}
