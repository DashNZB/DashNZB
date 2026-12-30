pub mod client;
pub mod pool;
pub mod protocol;
pub mod proxy;
pub mod throttle;
mod transport;

pub use pool::{
    AsyncDecodeBudget, BatchFetchOutcome, FetchStreamOptions, FetchStreamSummary, FetchWorkItem,
    FetchWorkResult, PoolPipelineTelemetry, ProviderAuthFailure, ProviderPool, ProviderWaitScope,
    RequiredServerFailure, StarvationPhase, TemporaryProviderUnavailable,
};
pub use protocol::{NntpError, NntpResult, NntpStreamReader, StatusLine};
