"""Local-only sidebar issue counts; never invoke business status/refresh APIs."""
from datetime import datetime

from flask import jsonify
from recharge.cmcc import SHANGHAI
from features.coupons.reminders import OCCUPIED, reminder_summary

FAILED = {'failed', 'partial', 'interrupted', 'missed', 'exhausted', 'auth_failed',
          'login_required', 'rate_limited', 'ineligible', 'unknown_result', 'uncertain'}


def _count_lingxi(jobs, known):
    return sum(job['login_id'] in known and job['state'] in FAILED for job in jobs.values())


def _count_recharge(jobs):
    return sum(job['state'] in FAILED for job in jobs.values())


def _count_wed_checkin(data, known):
    return sum(login_id in known and record.get('state') == 'failed'
               for login_id, record in data.get('records', {}).items())


def _count_checkin(data, known, day):
    total = 0
    observations = data.get('observations', {})
    for task in data.get('tasks', {}).values():
        if task['login_id'] not in known or not task['enabled'] or task['state'] not in FAILED:
            continue
        observed = observations.get(task['login_id'], {})
        complete = (observed.get('date') == day and
            (observed.get('today_state') == 'signed' if task['kind'] == 'signin'
             else observed.get('flash_state') in ('claimed', 'already_claimed')))
        total += not complete
    return total


def _count_monthly(data, known, day, month):
    total = 0
    for login_id, record in data.get('accounts', {}).items():
        if login_id not in known or not record['auto_enabled'] or record.get('completed_date') == day:
            continue
        observed = record.get('observation', {})
        rejected = (observed.get('month') == month and
                    any(observed.get(key) in FAILED for key in ('direct_state', 'bonus_state')))
        total += bool(record.get('query_error') or record.get('query_state') in FAILED or rejected)
    return total


def _count_star(data, known, day, month):
    problems = set()
    accounts_map = data.get('accounts', {})
    for login_id, record in accounts_map.items():
        observed = record.get('observation', {})
        complete = observed.get('date') == day and observed.get('today_state') == 'signed' and observed.get('month_claimed')
        if login_id in known and not complete and record.get('query_state') in FAILED:
            problems.add(login_id)
    for job in data.get('jobs', {}).values():
        if job['state'] in ('stopped', 'cancelled') or job.get('results_month') != month:
            continue
        for login_id, result in job.get('results', {}).items():
            observed = accounts_map.get(login_id, {}).get('observation', {})
            claimed = observed.get('date', '')[:6] == month and observed.get('month_claimed')
            if login_id in known and not claimed and result.get('state') in FAILED:
                problems.add(login_id)
    return len(problems)


def _count_coupons(records, known):
    # Accepted exchanges, closed/expired orders and unpaid orders are not failed
    # tasks. Only unresolved fee coupon submissions contribute to this badge.
    return sum(record.get('login_id') in known and record['state'] in ('unknown', 'uncertain')
               and record.get('category', 'fee') == 'fee' and record.get('kind') not in ('flow', 'rights')
               for record in records.values())


def failure_counts(accounts, snapshots, now):
    known = {account['id'] for account in accounts}
    day, month = now.strftime('%Y%m%d'), now.strftime('%Y%m')
    return {
        '/lingxi/tasks': _count_lingxi(snapshots.get('lingxi', {}), known),
        '/star-day': _count_star(snapshots.get('star', {}), known, day, month),
        '/recharge/': (_count_recharge(snapshots.get('recharge', {}))
                       + _count_wed_checkin(snapshots.get('wed_checkin', {}), known)),
        '/checkin': _count_checkin(snapshots.get('checkin', {}), known, day),
        '/monthly-coupon': _count_monthly(snapshots.get('monthly', {}), known, day, month),
        '/coupons': _count_coupons(snapshots.get('coupons', {}), known),
        'accounts': sum(account['status'] == 'login_required' for account in accounts),
    }


def register_navigation_status(app, accounts, sources, platforms):
    @app.get('/api/navigation/issues')
    def navigation_issues():
        now = datetime.now(SHANGHAI)
        known_accounts = accounts()
        known = {account['id'] for account in known_accounts}
        account_ids = [account['id'] for account in known_accounts]
        day, month = now.strftime('%Y%m%d'), now.strftime('%Y%m')
        counts = {'/lingxi/tasks': 0, '/star-day': 0, '/recharge/': 0,
                  '/checkin': 0, '/monthly-coupon': 0, '/coupons': 0,
                  'accounts': sum(account['status'] == 'login_required' for account in known_accounts)}
        if 'lingxi' in sources:
            owner, attribute = sources['lingxi']
            with owner.lock:
                counts['/lingxi/tasks'] = _count_lingxi(getattr(owner, attribute), known)
        if 'recharge' in sources:
            owner, attribute = sources['recharge']
            with owner.lock:
                counts['/recharge/'] += _count_recharge(getattr(owner, attribute))
        if 'wed_checkin' in sources:
            owner, attribute = sources['wed_checkin']
            with owner.lock:
                counts['/recharge/'] += _count_wed_checkin(getattr(owner, attribute), known)
        if 'checkin' in sources:
            owner, attribute = sources['checkin']
            with owner.lock:
                counts['/checkin'] = _count_checkin(getattr(owner, attribute), known, day)
        if 'monthly' in sources:
            owner, attribute = sources['monthly']
            with owner.lock:
                counts['/monthly-coupon'] = _count_monthly(getattr(owner, attribute), known, day, month)
        if 'star' in sources:
            owner, attribute = sources['star']
            with owner.lock:
                counts['/star-day'] = _count_star(getattr(owner, attribute), known, day, month)
        occupied = set()
        if 'coupons' in sources:
            owner, attribute = sources['coupons']
            with owner.lock:
                coupons_data = getattr(owner, attribute)
                counts['/coupons'] = _count_coupons(coupons_data, known)
                occupied = {(row.get('login_id'), row.get('coupon_id'))
                            for row in coupons_data.values() if row.get('state') in OCCUPIED}
        reminders = {'accounts': {}, 'total': 0}
        if 'coupon_reminders' in sources:
            owner, attribute = sources['coupon_reminders']
            occupied_rows = {idx: {'login_id': lid, 'coupon_id': cid, 'state': 'submitted'}
                             for idx, (lid, cid) in enumerate(occupied)}
            with owner.lock:
                reminders = reminder_summary(getattr(owner, attribute), account_ids, occupied_rows, now)
        member_benefits = app.extensions.get('member_benefits')
        member_counts = (member_benefits.available_counts(known)
                         if member_benefits is not None else {})
        counts['/member-benefits'] = sum(member_counts.values())
        net_age = app.extensions.get('net_age')
        net_age_counts = (net_age.available_counts({account['id'] for account in known_accounts if account['status'] == 'active'})
                          if net_age is not None else {})
        counts['/net-age'] = sum(net_age_counts.values())
        features = app.extensions.get('feature_control')
        for path, feature_id in {'/lingxi/tasks':'lingxi', '/recharge/':'recharge', '/checkin':'checkin',
                '/star-day':'star-day', '/monthly-coupon':'monthly-coupon', '/coupons':'coupons',
                '/member-benefits':'member-benefits', '/net-age':'net-age'}.items():
            if features is not None and not features.enabled(feature_id):
                counts[path] = 0
                if feature_id == 'coupons':
                    reminders = {'accounts': {}, 'total': 0}
                if feature_id == 'member-benefits':
                    member_counts = {}
                if feature_id == 'net-age':
                    net_age_counts = {}
        with platforms.lock:
            for entry in platforms.platforms.values():
                if entry['stopped'] or features is not None and not features.enabled(entry['id']) or not entry['controller'].metadata().get('active'):
                    continue
                counter = getattr(entry['controller'].scheduler, 'failure_count', None)
                if counter is not None:
                    count = counter()
                    counts[entry['home']] = count
                    if entry['navigation'] == 'checkin':
                        counts['/checkin'] += count
        return jsonify(counts=counts, coupon_reminders=reminders, member_benefit_counts=member_counts, net_age_counts=net_age_counts,
                       checked_at=now.isoformat())
