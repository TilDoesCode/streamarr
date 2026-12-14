using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Streamarr.Server.Auth;
using Streamarr.Server.Config;
using Streamarr.Server.Contracts;
using Streamarr.Server.Tunnels;
using Streamarr.Usenet.Models;

namespace Streamarr.Server.Controllers;

/// <summary>
/// Usenet provider config CRUD + connectivity test (BRIEF §6.2, DECISIONS.md #6).
/// The password is write-only: GETs return it masked; PUT omits-to-keep.
/// Admin session required (BRIEF §6.4).
/// </summary>
[ApiController]
[Authorize(Policy = AuthRoles.AdminPolicy)]
[Route("api/v1/config/providers")]
public class ProvidersController(
    ProviderConfigService providers,
    ProviderConnectionTester tester,
    Services.Diagnostics.UsenetSpeedTestService speedTester,
    TunnelConfigService tunnels,
    OutboundRouteResolver routes) : ControllerBase
{
    [HttpGet]
    [ProducesResponseType(typeof(IReadOnlyList<ProviderResponse>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<ProviderResponse>>> List(CancellationToken ct)
    {
        var table = await routes.SnapshotAsync(ct);
        return Ok((await providers.ListAsync(ct)).Select(p => ProviderResponse.From(p, table.ForProvider(p.TunnelId))).ToArray());
    }

    [HttpGet("{id}")]
    [ProducesResponseType(typeof(ProviderResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status400BadRequest)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status404NotFound)]
    public async Task<ActionResult<ProviderResponse>> Get(string id, CancellationToken ct)
    {
        if (InvalidId(id))
            return BadRequest(ErrorResponse.Of("invalid_provider_id", "The provider id is invalid."));

        var entity = await providers.GetAsync(id, ct);
        return entity is null
            ? NotFound(ErrorResponse.Of("not_found", $"No provider with id '{id}'."))
            : Ok(await ResponseAsync(entity, ct));
    }

    [HttpPost]
    [ProducesResponseType(typeof(ProviderResponse), StatusCodes.Status201Created)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status400BadRequest)]
    public async Task<ActionResult<ProviderResponse>> Create([FromBody] ProviderWrite write, CancellationToken ct)
    {
        if (write is null)
            return BadRequest(ErrorResponse.Of("invalid_provider", "A request body is required."));
        if (!string.IsNullOrWhiteSpace(write.Id))
            return BadRequest(ErrorResponse.Of("invalid_provider", "'id' is server-generated and must be omitted."));
        if (Validate(write) is { } error)
            return BadRequest(error);
        if (await UnknownTunnel(write.TunnelId, ct))
            return BadRequest(ErrorResponse.Of("invalid_provider", "'tunnelId' refers to no tunnel."));

        var entity = await providers.CreateAsync(write, ct);
        return CreatedAtAction(nameof(Get), new { id = entity.Id }, await ResponseAsync(entity, ct));
    }

    [HttpPut("{id}")]
    [ProducesResponseType(typeof(ProviderResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status400BadRequest)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status404NotFound)]
    public async Task<ActionResult<ProviderResponse>> Update(string id, [FromBody] ProviderWrite write, CancellationToken ct)
    {
        if (InvalidId(id))
            return BadRequest(ErrorResponse.Of("invalid_provider_id", "The provider id is invalid."));
        if (Validate(write) is { } error)
            return BadRequest(error);
        if (await UnknownTunnel(write.TunnelId, ct))
            return BadRequest(ErrorResponse.Of("invalid_provider", "'tunnelId' refers to no tunnel."));

        var entity = await providers.UpdateAsync(id, write, ct);
        return entity is null
            ? NotFound(ErrorResponse.Of("not_found", $"No provider with id '{id}'."))
            : Ok(await ResponseAsync(entity, ct));
    }

    [HttpDelete("{id}")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status400BadRequest)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Delete(string id, CancellationToken ct)
    {
        if (InvalidId(id))
            return BadRequest(ErrorResponse.Of("invalid_provider_id", "The provider id is invalid."));

        return await providers.DeleteAsync(id, ct)
            ? NoContent()
            : NotFound(ErrorResponse.Of("not_found", $"No provider with id '{id}'."));
    }

    /// <summary>Atomically assigns contiguous priorities in the supplied full order.</summary>
    [HttpPut("order")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Reorder([FromBody] ReorderRequest request, CancellationToken ct)
    {
        if (request?.Ids is null || request.Ids.Any(InvalidId) ||
            request.Ids.Distinct(StringComparer.Ordinal).Count() != request.Ids.Count)
        {
            return BadRequest(ErrorResponse.Of("invalid_order", "'ids' must contain each provider id exactly once."));
        }

        return await providers.ReorderAsync(request.Ids, ct)
            ? NoContent()
            : BadRequest(ErrorResponse.Of("invalid_order", "'ids' must contain each provider id exactly once."));
    }

    /// <summary>
    /// Connect + AUTHINFO against the stored provider through its route; report achievable connections. A provider
    /// routed through a tunnel that is not connected fails immediately with <c>errorCode: "vpn_down"</c>.
    /// </summary>
    [HttpPost("{id}/test")]
    [ProducesResponseType(typeof(ProviderTestResult), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status400BadRequest)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status404NotFound)]
    public async Task<ActionResult<ProviderTestResult>> Test(string id, CancellationToken ct)
    {
        if (InvalidId(id))
            return BadRequest(ErrorResponse.Of("invalid_provider_id", "The provider id is invalid."));

        var entity = await providers.GetAsync(id, ct);
        if (entity is null)
            return NotFound(ErrorResponse.Of("not_found", $"No provider with id '{id}'."));

        var route = await routes.ForProviderAsync(entity.TunnelId, ct);
        if (!route.Usable)
            return Ok(ProviderTestResult.VpnDown(route, Math.Clamp(entity.MaxConnections, 1, 100)));
        return Ok((await tester.TestAsync(providers.ToProvider(entity), ct)) with { Route = route });
    }

    /// <summary>
    /// Transfer real article bodies through the stored provider and report NNTP throughput
    /// plus conservative video-streaming headroom. This consumes provider traffic. Only connections the
    /// live pool has free are used (fewer next to active streams; see <c>notice</c>), so playback keeps its own.
    /// </summary>
    [HttpPost("{id}/speedtest")]
    [ProducesResponseType(typeof(ProviderSpeedTestResult), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status400BadRequest)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status404NotFound)]
    [ProducesResponseType(typeof(ErrorResponse), StatusCodes.Status503ServiceUnavailable)]
    public async Task<ActionResult<ProviderSpeedTestResult>> SpeedTest(
        string id,
        [FromBody] ProviderSpeedTestRequest? request,
        CancellationToken ct)
    {
        if (InvalidId(id))
            return BadRequest(ErrorResponse.Of("invalid_provider_id", "The provider id is invalid."));
        if (request?.DurationSeconds is < 1 or > 15)
            return BadRequest(ErrorResponse.Of("invalid_speedtest", "'durationSeconds' must be between 1 and 15."));
        if (request?.MessageId?.Length > 1_000 ||
            Options.StreamarrOptionsValidator.ContainsControl(request?.MessageId))
        {
            return BadRequest(ErrorResponse.Of("invalid_speedtest", "The article message-id is invalid."));
        }
        if (!string.IsNullOrWhiteSpace(request?.MessageId))
        {
            try
            {
                _ = new SegmentId(request.MessageId);
            }
            catch (ArgumentException)
            {
                return BadRequest(ErrorResponse.Of("invalid_speedtest", "The article message-id is invalid."));
            }
        }

        var entity = await providers.GetAsync(id, ct);
        if (entity is null)
            return NotFound(ErrorResponse.Of("not_found", $"No provider with id '{id}'."));

        var route = await routes.ForProviderAsync(entity.TunnelId, ct);
        if (!route.Usable)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, ErrorResponse.Of(TunnelUnavailableException.Code, OutboundRouteResolver.Unavailable(route).Message));

        return Ok(await speedTester.TestProviderAsync(
            await providers.SpeedTargetAsync(entity, ct),
            request?.MessageId,
            request?.DurationSeconds ?? 8,
            ct));
    }

    private async Task<ProviderResponse> ResponseAsync(Persistence.Entities.ProviderEntity entity, CancellationToken ct)
        => ProviderResponse.From(entity, await routes.ForProviderAsync(entity.TunnelId, ct));

    private async Task<bool> UnknownTunnel(string? tunnelId, CancellationToken ct)
    {
        var id = ProviderConfigService.NormalizeTunnelId(tunnelId);
        return id is not null && (InvalidId(id) || !await tunnels.ExistsAsync(id, ct));
    }

    private static ErrorResponse? Validate(ProviderWrite write)
    {
        if (write is null || string.IsNullOrWhiteSpace(write.Name))
            return ErrorResponse.Of("invalid_provider", "A non-empty 'name' is required.");
        if (string.IsNullOrWhiteSpace(write.Host))
            return ErrorResponse.Of("invalid_provider", "A non-empty 'host' is required.");
        if (write.Name.Length > 128)
            return ErrorResponse.Of("invalid_provider", "'name' must not exceed 128 characters.");
        if (Options.StreamarrOptionsValidator.ContainsControl(write.Name))
            return ErrorResponse.Of("invalid_provider", "'name' must not contain control characters.");
        if (write.Id is { } suppliedId && InvalidId(suppliedId))
            return ErrorResponse.Of("invalid_provider", "'id' is invalid.");
        if (!Options.StreamarrOptionsValidator.IsValidHost(write.Host))
            return ErrorResponse.Of("invalid_provider", "'host' must be a valid hostname or IP address.");
        if (write.Port is < 1 or > 65535)
            return ErrorResponse.Of("invalid_provider", "'port' must be between 1 and 65535.");
        if (write.MaxConnections is < 1 or > 100)
            return ErrorResponse.Of("invalid_provider", "'maxConnections' must be between 1 and 100.");
        if (write.RetentionDays is < 1 or > 20_000)
            return ErrorResponse.Of("invalid_provider", "'retentionDays' must be between 1 and 20000.");
        if (write.Priority is < 0 or > 100_000)
            return ErrorResponse.Of("invalid_provider", "'priority' must be between 0 and 100000.");
        if (write.TunnelId is { Length: > 128 } || Options.StreamarrOptionsValidator.ContainsControl(write.TunnelId))
            return ErrorResponse.Of("invalid_provider", "'tunnelId' is invalid.");
        if (write.Username?.Length > 512 || write.Password?.Length > 4096 ||
            Options.StreamarrOptionsValidator.ContainsControl(write.Username) ||
            Options.StreamarrOptionsValidator.ContainsControl(write.Password))
            return ErrorResponse.Of("invalid_provider", "Provider credentials are too long or contain control characters.");
        return null;
    }

    private static bool InvalidId(string id)
        => string.IsNullOrWhiteSpace(id) || id.Length > 128 ||
           Options.StreamarrOptionsValidator.ContainsControl(id);
}
