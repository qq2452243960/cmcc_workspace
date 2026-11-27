"""Carry a business feature's permission into HTTP sessions and pool workers."""
from concurrent.futures import Executor, ThreadPoolExecutor as BaseExecutor, wait as wait_futures
from contextlib import contextmanager
from contextvars import ContextVar, copy_context
from threading import Lock

current_feature = ContextVar('workspace_feature', default=None)
current_regular_executor = ContextVar('workspace_regular_executor', default=None)

DEFAULT_REGULAR_POOL_WORKERS = 16


class FeatureLease:
    def __init__(self, manager, feature_id):
        self.manager, self.feature_id = manager, feature_id
        self.generation = manager.generations.get(feature_id, 0)

    def allowed(self):
        return (self.manager.enabled(self.feature_id)
                and self.manager.generations.get(self.feature_id, 0) == self.generation)


@contextmanager
def feature_scope(lease):
    token = current_feature.set(lease)
    try:
        yield
    finally:
        current_feature.reset(token)


def feature_running():
    lease = current_feature.get()
    return lease is None or lease.allowed()


@contextmanager
def regular_executor_scope(executor):
    token = current_regular_executor.set(executor)
    try:
        yield executor
    finally:
        current_regular_executor.reset(token)


def active_regular_executor():
    return current_regular_executor.get()


class ThreadPoolExecutor(BaseExecutor):
    def submit(self, function, /, *args, **kwargs):
        return super().submit(copy_context().run, function, *args, **kwargs)


class SharedExecutorLease(Executor):
    """Per-scheduler handle backed by a single SharedBackgroundPool.

    Shutting down a lease stops accepting new work for that scheduler, cancels
    only its queued futures, and waits (if requested) only for its in-flight
    futures—without shutting down the underlying shared pool.
    """

    def __init__(self, pool, *, name=''):
        self.pool = pool
        self.name = name
        self._lock = Lock()
        self._lease_shutdown = False
        self._futures = set()

    @property
    def _shutdown(self):
        return self._lease_shutdown or self.pool._shutdown

    @property
    def _max_workers(self):
        return self.pool._max_workers

    @property
    def max_workers(self):
        return self.pool._max_workers

    def _discard_future(self, future):
        with self._lock:
            self._futures.discard(future)

    def submit(self, function, /, *args, **kwargs):
        with self._lock:
            if self._lease_shutdown or self.pool._shutdown:
                raise RuntimeError('cannot schedule new futures after shutdown')
            future = self.pool.submit(function, *args, **kwargs)
            self._futures.add(future)
        future.add_done_callback(self._discard_future)
        return future

    def shutdown(self, wait=True, *, cancel_futures=False):
        with self._lock:
            self._lease_shutdown = True
            pending = list(self._futures)
        if cancel_futures:
            for future in pending:
                future.cancel()
        if wait and pending:
            wait_futures(pending)


class SharedBackgroundPool(ThreadPoolExecutor):
    """Shared bounded worker pool for regular (non-grabbing) background tasks."""

    def __init__(self, max_workers=DEFAULT_REGULAR_POOL_WORKERS, *, thread_name_prefix='regular-bg'):
        if max_workers < 1:
            raise ValueError('max_workers must be >= 1')
        super().__init__(max_workers=max_workers, thread_name_prefix=thread_name_prefix)

    @property
    def max_workers(self):
        return self._max_workers

    def lease(self, name=''):
        return SharedExecutorLease(self, name=name)


def create_regular_executor(max_workers=DEFAULT_REGULAR_POOL_WORKERS, *, thread_name_prefix='regular-bg'):
    return SharedBackgroundPool(max_workers=max_workers, thread_name_prefix=thread_name_prefix)


def bind_regular_executor(executor, *, max_workers, thread_name_prefix):
    """Bind a regular scheduler to a shared pool lease, injected executor, or local pool."""
    resolved = executor if executor is not None else active_regular_executor()
    if isinstance(resolved, SharedBackgroundPool):
        return resolved.lease(thread_name_prefix), False
    if resolved is not None:
        return resolved, False
    return ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix=thread_name_prefix), True


def shutdown_regular_executor(executor, *, owns_executor, wait=False, cancel_futures=True):
    if owns_executor or isinstance(executor, SharedExecutorLease):
        executor.shutdown(wait=wait, cancel_futures=cancel_futures)
