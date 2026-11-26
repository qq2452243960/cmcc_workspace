"""Flask routes for China Mobile membership benefits."""
from flask import jsonify, request


def _s():
    from . import service
    return service


def register_member_benefits(app, credentials, cache, *, recover=None):
    service = _s().MemberBenefits(credentials, cache, recover=recover)
    app.extensions['member_benefits'] = service

    @app.errorhandler(_s().MemberBenefitsError)
    def member_benefits_error(error):
        payload = {'error': str(error), 'code': error.code}
        if error.verification_url:
            payload['verification_url'] = error.verification_url
        if error.resume_available:
            payload['resume_available'] = True
        if error.verification_sms:
            payload['verification_sms'] = True
        return jsonify(payload), error.status

    @app.get('/member-benefits')
    def member_benefits_page():
        from workspace.ui_assets import render_ui_page
        return render_ui_page(
            'member-benefits',
            'member_benefits.html',
            title='会员领取 · 本地工具台',
            workspace='member-benefits',
            feature='member-benefits',
        )

    @app.get('/api/member-benefits/status')
    def member_benefits_status():
        return jsonify(service.query(request.args.get('login_id')))

    @app.get('/api/member-benefits/offers')
    def member_benefits_offers():
        args = request.args
        return jsonify(service.offers(args.get('login_id'), args.get('member_id'),
                                      args.get('benefit_key'), args.get('sku_id')))

    @app.post('/api/member-benefits/starbucks/sms')
    def member_benefits_starbucks_sms():
        data = request.get_json(silent=True)
        login_id = _s()._public_id(data.get('login_id')) if isinstance(data, dict) else ''
        if not login_id:
            raise _s().MemberBenefitsError('请选择共享账号。', 'MEMBER_ACCOUNT_NOT_FOUND', 400)
        return jsonify(service.starbucks_sms(login_id))

    @app.post('/api/member-benefits/starbucks/claim')
    def member_benefits_starbucks_claim():
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise _s().MemberBenefitsError('请填写领取验证码。', 'MEMBER_SMS_FORMAT', 400)
        return jsonify(service.starbucks_claim(_s()._public_id(data.get('login_id')),
                                               _s()._public_id(data.get('operation_id')),
                                               str(data.get('sms_code') or '')))

    @app.post('/api/member-benefits/campus/<action>')
    def member_benefits_campus(action):
        data = request.get_json(silent=True) or {}
        login_id = _s()._public_id(data.get('login_id')) if isinstance(data, dict) else ''
        if not login_id:
            raise _s().MemberBenefitsError('请选择共享账号。', 'MEMBER_ACCOUNT_NOT_FOUND', 400)
        if action == 'claim':
            return jsonify(service.campus_claim(login_id, _s()._public_id(data.get('operation_id')),
                                                 str(data.get('sms_code') or '')))
        if action == 'resume':
            return jsonify(service.campus_claim(login_id, _s()._public_id(data.get('operation_id')), '', resume=True))
        if action not in ('prepare', 'sms'):
            raise _s().MemberBenefitsError('操作不存在。', 'MEMBER_OFFER_NOT_FOUND', 404)
        sku_id = _s()._public_id(data.get('sku_id'))
        if not sku_id.isdigit():
            raise _s().MemberBenefitsError('请选择要领取的福袋商品。', 'MEMBER_OFFER_NOT_FOUND', 400)
        if action == 'sms' and data.get('agreed') is not True:
            raise _s().MemberBenefitsError('请先阅读并确认商品受理说明。', 'MEMBER_AGREEMENT_REQUIRED', 400)
        if action == 'prepare':
            member_id = _s()._public_id(data.get('member_id', _s().CAMPUS_MEMBER))
            if member_id not in (_s().CAMPUS_MEMBER, _s().PLATINUM_MEMBER):
                raise _s().MemberBenefitsError('请选择当前可在本地领取的会员福袋。', 'MEMBER_OFFER_NOT_FOUND', 404)
            return jsonify(service.campus_prepare(login_id, sku_id, member_id=member_id))
        return jsonify(service.campus_sms(login_id, sku_id, _s()._public_id(data.get('preparation_id'))))

    @app.post('/api/member-benefits/discount/<action>')
    def member_benefits_discount(action):
        data = request.get_json(silent=True) or {}
        login_id = _s()._public_id(data.get('login_id')) if isinstance(data, dict) else ''
        if not login_id:
            raise _s().MemberBenefitsError('请选择共享账号。', 'MEMBER_ACCOUNT_NOT_FOUND', 400)
        if action == 'claim':
            return jsonify(service.discount_claim(login_id, _s()._public_id(data.get('operation_id')),
                                                   str(data.get('sms_code') or '')))
        if action == 'resume':
            return jsonify(service.discount_claim(login_id, _s()._public_id(data.get('operation_id')), '', resume=True))
        if action not in ('prepare', 'sms'):
            raise _s().MemberBenefitsError('操作不存在。', 'MEMBER_OFFER_NOT_FOUND', 404)
        sku_id = _s()._public_id(data.get('sku_id'))
        if not sku_id.isdigit():
            raise _s().MemberBenefitsError('请选择要订购的五折商品。', 'MEMBER_OFFER_NOT_FOUND', 400)
        if action == 'sms':
            if data.get('agreed') is not True:
                raise _s().MemberBenefitsError('请先确认价格和商品受理说明。',
                                          'MEMBER_AGREEMENT_REQUIRED', 400)
            return jsonify(service.discount_sms(
                login_id, sku_id, _s()._public_id(data.get('preparation_id'))))
        member_id = _s()._public_id(data.get('member_id'))
        benefit_key = _s()._public_id(data.get('benefit_key'))
        if not member_id or not benefit_key:
            raise _s().MemberBenefitsError('五折购商品信息已失效，请刷新后重试。',
                                      'MEMBER_OFFER_NOT_FOUND', 400)
        return jsonify(service.discount_prepare(login_id, member_id, benefit_key, sku_id))

    @app.get('/api/member-benefits/suixin')
    def member_benefits_suixin():
        args = request.args
        return jsonify(service.suixin(args.get('login_id'), args.get('product_key')))

    @app.post('/api/member-benefits/suixin/<action>')
    def member_benefits_suixin_action(action):
        data = request.get_json(silent=True)
        login_id = _s()._public_id(data.get('login_id')) if isinstance(data, dict) else ''
        if not login_id:
            raise _s().MemberBenefitsError('请选择共享账号。', 'MEMBER_ACCOUNT_NOT_FOUND', 400)
        if action == 'prepare':
            product_key, offer_id = _s()._public_id(data.get('product_key')), _s()._public_id(data.get('offer_id'))
            if not product_key or not offer_id:
                raise _s().MemberBenefitsError('请选择要领取的随心系商品。', 'MEMBER_OFFER_NOT_FOUND', 400)
            return jsonify(service.suixin_prepare(login_id, product_key, offer_id))
        operation_id = _s()._public_id(data.get('operation_id'))
        if action == 'sms':
            if data.get('agreed') is not True:
                raise _s().MemberBenefitsError('请先阅读并确认领取说明。', 'MEMBER_AGREEMENT_REQUIRED', 400)
            return jsonify(service.suixin_sms(login_id, operation_id))
        if action == 'verification-sms':
            return jsonify(service.suixin_verification_sms(login_id, operation_id))
        if action in ('claim', 'resume', 'verification-claim'):
            return jsonify(service.suixin_claim(login_id, operation_id, str(data.get('sms_code') or ''),
                                               resume=action == 'resume', verification_sms=action == 'verification-claim'))
        raise _s().MemberBenefitsError('操作不存在。', 'MEMBER_OFFER_NOT_FOUND', 404)
