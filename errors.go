package main

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"syscall"

	"golang.org/x/crypto/ssh"

	"github.com/cornyk/meilisearch-manager/internal/i18n"
	"github.com/cornyk/meilisearch-manager/internal/meili"
	"github.com/cornyk/meilisearch-manager/internal/tunnel"
)

// translated is an error with a user-facing message that still wraps the
// original error (for errors.Is / errors.As).
type translated struct {
	msg string
	err error
}

func (t translated) Error() string { return t.msg }
func (t translated) Unwrap() error { return t.err }

// tr returns the translated message key (formatted with args) wrapping err.
func tr(err error, key string, args ...any) error {
	return translated{msg: i18n.T(key, args...), err: err}
}

// dialError explains why a direct connection to addr failed.
func dialError(addr string, err error) error {
	var dns *net.DNSError
	var ne net.Error
	switch {
	case errors.Is(err, context.Canceled):
		return err
	case errors.As(err, &dns):
		return tr(err, "net.dns", dns.Name)
	case errors.Is(err, syscall.ECONNREFUSED):
		return tr(err, "net.refused", addr)
	case errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()):
		return tr(err, "net.timeout", addr)
	}
	return tr(err, "net.other", addr, err)
}

// tunnelError explains why a connection through jump host jump to target
// failed: at the jump host, at login, or between the jump host and target.
func tunnelError(jump, target, mode, keyFile string, err error) error {
	var hke *tunnel.HostKeyError
	var oce *ssh.OpenChannelError
	var te *tunnel.TargetError
	switch {
	case errors.As(err, &hke):
		if hke.Changed {
			return tr(err, "ssh.changed", hke.Host, hke.KeyType, hke.Fingerprint)
		}
		return tr(err, "ssh.unknownkey", hke.Host)
	case errors.Is(err, tunnel.ErrNoAgentKeys):
		return tr(err, "ssh.noagent")
	case errors.Is(err, tunnel.ErrNoAuth):
		return tr(err, "ssh.noauth")
	case errors.Is(err, tunnel.ErrNeedsPassphrase):
		return tr(err, "ssh.passphrase")
	case errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrPermission):
		return tr(err, "ssh.keyfile", keyFile, err)
	case strings.Contains(err.Error(), "unable to authenticate"):
		return tr(err, "ssh.auth."+mode, jump)
	case errors.As(err, &oce):
		return tr(err, "ssh.target", target, oce.Message)
	case errors.As(err, &te) && errors.Is(err, context.DeadlineExceeded):
		return tr(err, "ssh.targettimeout", target)
	case errors.As(err, &te) && errors.Is(err, context.Canceled):
		return err
	case errors.As(err, &te):
		return tr(err, "ssh.target", target, te.Err)
	case strings.Contains(err.Error(), "ssh: handshake failed") &&
		(errors.Is(err, io.EOF) || errors.Is(err, syscall.ECONNRESET)):
		return tr(err, "ssh.closed", jump)
	case strings.Contains(err.Error(), "ssh: handshake failed"):
		return tr(err, "ssh.jump", jump, err)
	case errors.Is(err, context.Canceled):
		return err
	}
	return tr(err, "ssh.jump", jump, err)
}

// asHostKey returns the host key error inside err, if any.
func asHostKey(err error) *tunnel.HostKeyError {
	var hke *tunnel.HostKeyError
	if errors.As(err, &hke) {
		return hke
	}
	return nil
}

// apiError turns HTTP, network and Meilisearch errors into messages for the user.
func apiError(err error) error {
	if err == nil {
		return nil
	}
	// Dial errors are translated already but arrive wrapped in *url.Error,
	// whose text starts with the method and URL.
	var t translated
	if errors.As(err, &t) {
		return t
	}
	var ae *meili.APIError
	var ue *url.Error
	if errors.As(err, &ae) {
		switch {
		case ae.Code == "missing_authorization_header":
			return tr(err, "api.nokey")
		case ae.Code == "invalid_api_key":
			return tr(err, "api.badkey")
		case ae.Code != "":
			return tr(err, "api.error", ae.Message, ae.Code)
		case ae.Status == http.StatusUnauthorized || ae.Status == http.StatusForbidden:
			return tr(err, "api.denied", ae.Status)
		}
		return tr(err, "api.http", ae.Status, ae.Message)
	}
	if errors.Is(err, meili.ErrBadPath) {
		return tr(err, "api.badpath", "")
	}
	switch {
	case errors.Is(err, context.Canceled):
		return err
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF), errors.Is(err, net.ErrClosed),
		errors.Is(err, syscall.ECONNRESET), errors.Is(err, syscall.EPIPE):
		return tr(err, "net.lost", err)
	}
	var cve *tls.CertificateVerificationError
	var rhe tls.RecordHeaderError
	switch {
	case errors.As(err, &cve):
		return tr(err, "net.cert", cve.Err)
	case errors.As(err, &rhe):
		return tr(err, "net.nottls")
	}
	var ne net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()) {
		return tr(err, "net.slow")
	}
	if errors.As(err, &ue) && strings.Contains(ue.Err.Error(), "server gave HTTP response to HTTPS client") {
		return tr(err, "net.nottls")
	}
	return err
}
