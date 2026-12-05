# QNX-PartitionGuard — Dual-Target QNX Neutrino 8.0 & Host C99 Build System
# Copyright (c) 2026 Ngo Minh Tam — MIT License

QCC          ?= qcc
HOST_CC      ?= cc
SECPOLC      ?= secpolcompile
MKIFS        ?= mkifs
NODE         ?= node

INC_FLAGS    := -Iqnx-c/include
C99_FLAGS    := -std=c99 -Wall -Wextra -Werror -O2
QNX_LIBS     := -lsecpol

CORE_SRCS    := qnx-c/src/pguard_core.c qnx-c/src/pguard_aps.c
RESMGR_SRCS  := $(CORE_SRCS) qnx-c/src/pguard_resmgr.c
HOST_SRCS    := $(RESMGR_SRCS) qnx-c/src/pguard_host_cli.c

.PHONY: all qnx-x86_64 qnx-aarch64 secpol qnx-ifs-x86_64 qnx-ifs-aarch64 host-test verify clean

all: host-test verify

qnx-x86_64:
	@mkdir -p build/qnx-x86_64
	$(QCC) -Vgcc_ntox86_64 $(C99_FLAGS) $(INC_FLAGS) $(RESMGR_SRCS) $(QNX_LIBS) -o build/qnx-x86_64/pguard_resmgr

qnx-aarch64:
	@mkdir -p build/qnx-aarch64
	$(QCC) -Vgcc_ntoaarch64le $(C99_FLAGS) $(INC_FLAGS) $(RESMGR_SRCS) $(QNX_LIBS) -o build/qnx-aarch64/pguard_resmgr

secpol:
	@mkdir -p build
	$(SECPOLC) -o build/secpol.bin qnx-c/policy/pguard.secpol

qnx-ifs-x86_64: qnx-x86_64 secpol
	$(MKIFS) -v qnx-c/ifs/pguard_x86_64.build build/pguard_x86_64.ifs

qnx-ifs-aarch64: qnx-aarch64 secpol
	$(MKIFS) -v qnx-c/ifs/pguard_aarch64.build build/pguard_aarch64.ifs

host-test:
	@mkdir -p build/host
	$(HOST_CC) $(C99_FLAGS) $(INC_FLAGS) $(HOST_SRCS) -o build/host/pguard_host_cli
	./build/host/pguard_host_cli --ticks 240 > build/host/parity_snapshot.json

verify:
	$(NODE) tests/verify.mjs

clean:
	rm -rf build pguard_host_cli.exe *.obj
